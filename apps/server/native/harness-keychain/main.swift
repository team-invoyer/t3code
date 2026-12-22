// harness-keychain: the only program allowed to read Harness Keychain items without a prompt.
//
// It speaks the subset of `/usr/bin/security` the server uses (see
// apps/server/src/harness/accounts/keychain.ts), touches only `harness-account-*` items, never
// shows a Keychain dialog, and answers only the running Harness server: its parent must be
// signed by the owner's team AND be the listener behind the server's credentials socket file
// (SocketCheck.swift). The signature alone is not enough, since the signed app also runs as plain
// node for anyone who starts it.
//
// Exit codes follow `security` where they overlap: 0 ok, 44 item not found. Our own: 51 the
// item exists but is not locked to this helper (reading it would need the owner's dialog),
// 64 bad arguments, 77 caller refused, 1 any other Keychain failure.

import Darwin
import Foundation
import Security

let exitNotFound: Int32 = 44
let exitNeedsDialog: Int32 = 51
let exitUsage: Int32 = 64
let exitRefused: Int32 = 77

func fail(_ code: Int32, _ message: String) -> Never {
  FileHandle.standardError.write(Data("harness-keychain: \(message)\n".utf8))
  exit(code)
}

// MARK: caller check

func ownHome() -> String {
  // Not $HOME: the caller sets the environment.
  guard let entry = getpwuid(getuid()), let dir = entry.pointee.pw_dir else {
    fail(exitRefused, "no home folder")
  }
  return String(cString: dir)
}

func signatureHolds(pid: pid_t, requirement text: String) -> Bool {
  var requirement: SecRequirement?
  guard SecRequirementCreateWithString(text as CFString, [], &requirement) == errSecSuccess,
    let requirement
  else { return false }
  var code: SecCode?
  let attributes = [kSecGuestAttributePid: NSNumber(value: pid)] as CFDictionary
  guard SecCodeCopyGuestWithAttributes(nil, attributes, [], &code) == errSecSuccess, let code
  else { return false }
  return SecCodeCheckValidity(code, [], requirement) == errSecSuccess
}

func requireHarnessServer() {
  let parent = getppid()
  guard signatureHolds(pid: parent, requirement: parentRequirement) else {
    fail(exitRefused, "the caller is not signed by the Resolver team")
  }
  let socket = (ownHome() as NSString).appendingPathComponent(serverSocket)
  guard parentListens(at: socket) else {
    fail(exitRefused, "the caller is not the running Resolver server")
  }
}

// MARK: arguments

struct Request {
  var verb: String
  var service = ""
  var account = ""
  var password: String?
  var printPassword = false
  var update = false
}

/// One `security -i` line: words split on spaces, double quotes group, a backslash escapes.
func words(of line: String) -> [String] {
  var result: [String] = []
  var word = ""
  var quoted = false
  var started = false
  var escaped = false
  for char in line {
    if escaped {
      word.append(char)
      escaped = false
    } else if char == "\\" && quoted {
      escaped = true
    } else if char == "\"" {
      quoted.toggle()
      started = true
    } else if char == " " && !quoted {
      if started { result.append(word) }
      word = ""
      started = false
    } else {
      word.append(char)
      started = true
    }
  }
  if started { result.append(word) }
  return result
}

func parse(_ arguments: [String]) -> Request {
  guard let verb = arguments.first,
    ["find-generic-password", "add-generic-password", "delete-generic-password"].contains(verb)
  else { fail(exitUsage, "unsupported command") }
  var request = Request(verb: verb)
  var index = 1
  func value() -> String {
    index += 1
    guard index < arguments.count else { fail(exitUsage, "missing value") }
    return arguments[index]
  }
  while index < arguments.count {
    switch arguments[index] {
    case "-s": request.service = value()
    case "-a": request.account = value()
    case "-w":
      if verb == "find-generic-password" { request.printPassword = true } else {
        request.password = value()
      }
    case "-U": request.update = true
    // This helper is the only trusted app, whatever the caller names.
    case "-T": _ = value()
    default: fail(exitUsage, "unsupported option")
    }
    index += 1
  }
  guard request.service.hasPrefix("harness-account-"), request.account == "harness" else {
    fail(exitUsage, "not a Resolver item")
  }
  return request
}

// MARK: Keychain

func query(_ request: Request) -> [CFString: Any] {
  [
    kSecClass: kSecClassGenericPassword,
    kSecAttrService: request.service,
    kSecAttrAccount: request.account,
  ]
}

func check(_ status: OSStatus) {
  switch status {
  case errSecSuccess: return
  case errSecItemNotFound: exit(exitNotFound)
  case errSecInteractionNotAllowed, errSecAuthFailed: exit(exitNeedsDialog)
  default: fail(1, "Keychain error \(status)")
  }
}

func ownAccess(label: String) -> SecAccess {
  var me: SecTrustedApplication?
  check(SecTrustedApplicationCreateFromPath(nil, &me))
  var access: SecAccess?
  check(SecAccessCreate(label as CFString, [me!] as CFArray, &access))
  return access!
}

func run(_ request: Request) {
  switch request.verb {
  case "find-generic-password":
    var q = query(request)
    q[kSecReturnData] = true
    q[kSecMatchLimit] = kSecMatchLimitOne
    var result: CFTypeRef?
    check(SecItemCopyMatching(q as CFDictionary, &result))
    guard let data = result as? Data else { fail(1, "no data") }
    if request.printPassword { FileHandle.standardOutput.write(data + Data("\n".utf8)) }
  case "delete-generic-password":
    check(SecItemDelete(query(request) as CFDictionary))
  default:
    guard let password = request.password else { fail(exitUsage, "missing -w") }
    let data = Data(password.utf8)
    if request.update {
      let status = SecItemUpdate(
        query(request) as CFDictionary, [kSecValueData: data] as CFDictionary)
      if status != errSecItemNotFound { return check(status) }
    }
    var add = query(request)
    add[kSecValueData] = data
    add[kSecAttrAccess] = ownAccess(label: request.service)
    check(SecItemAdd(add as CFDictionary, nil))
  }
}

// MARK: main

// Never show the owner a Keychain dialog: an item this helper may not read fails instead.
SecKeychainSetUserInteractionAllowed(false)
requireHarnessServer()

let arguments = Array(CommandLine.arguments.dropFirst())
if arguments == ["-i"] {
  while let line = readLine(strippingNewline: true) {
    if line.isEmpty { continue }
    run(parse(words(of: line)))
  }
} else {
  run(parse(arguments))
}
