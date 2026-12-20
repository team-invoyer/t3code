import Darwin

/// True when this process's parent is the listener behind the socket file at `socketPath`.
///
/// It connects to the file and asks the kernel which process listens on the other end
/// (`LOCAL_PEERPID`). A listener that only kept the path's name, after the file was removed and
/// someone else bound a new one there, does not count: the connection reaches the new file's owner.
func parentListens(at socketPath: String) -> Bool {
  let parent = getppid()
  let fd = socket(AF_UNIX, SOCK_STREAM, 0)
  guard fd >= 0 else { return false }
  defer { close(fd) }

  var address = sockaddr_un()
  address.sun_family = sa_family_t(AF_UNIX)
  let capacity = MemoryLayout.size(ofValue: address.sun_path)
  let bytes = Array(socketPath.utf8)
  guard bytes.count < capacity else { return false }
  withUnsafeMutableBytes(of: &address.sun_path) { raw in
    raw.copyBytes(from: bytes)
    raw[bytes.count] = 0
  }
  address.sun_len = UInt8(MemoryLayout<sockaddr_un>.size)
  let connected = withUnsafePointer(to: &address) {
    $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
      connect(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
    }
  }
  guard connected == 0 else { return false }

  var peer: pid_t = 0
  var length = socklen_t(MemoryLayout<pid_t>.size)
  guard getsockopt(fd, SOL_LOCAL, LOCAL_PEERPID, &peer, &length) == 0 else { return false }
  return peer == parent
}
