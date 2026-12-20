// Test-only: exits 0 when this probe's parent is the listener behind the socket path, else 77.
import Darwin

let arguments = CommandLine.arguments
guard arguments.count == 2 else { exit(64) }
exit(parentListens(at: arguments[1]) ? 0 : 77)
