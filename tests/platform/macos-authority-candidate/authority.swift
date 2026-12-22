import Darwin
import CryptoKit
import Foundation
import Security

private let rootPath = "/private/tmp/sypi-authority-trial"
private let socketPath = rootPath + "/authority.sock"
private let authorityPath = rootPath + "/authority"
private let approvalPath = rootPath + "/Approval.app"
private let approvalExecutable = approvalPath + "/Contents/MacOS/authority-approval"
private let counterName = "counter"
private let approvalIdentifier = "org.sypi.macos-authority-approval"
private let authorityIdentifier = "org.sypi.macos-authority"
private let operationScope = "synthetic-counter.increment-once.v1"
private let operationImpact = "If approved, requests local authentication and signs this exact one-use nonce with a nonpersistent Secure Enclave key, then atomically replaces /private/tmp/sypi-authority-trial/counter from 0 to 1 once. The secure-key signature may cause a separate system authentication prompt for this same operation. The operator-started trial creates one root-owned UNIX socket at /private/tmp/sypi-authority-trial/authority.sock for at most 85 seconds and removes only that exact socket on exit. No app-controlled file, command, provider, credential, grant, account, or network action is part of the consent. macOS authentication-subsystem side effects are OS-managed and not characterized."
private let operationLifetime: UInt64 = 30_000_000_000
private let serviceLifetime: UInt64 = 45_000_000_000

private struct CandidateFailure: Error, CustomStringConvertible {
  let description: String

  init(_ description: String) {
    self.description = description
  }
}

private struct PeerIdentity: Codable, Equatable {
  let auditSession: Int32
  let auditUser: UInt32
  let effectiveGroup: UInt32
  let effectiveUser: UInt32
  let pid: Int32
  let pidVersion: Int32
}

private struct CanonicalOperation: Codable, Equatable {
  let authorityGeneration: String
  let expiresAtMonotonicNanoseconds: UInt64
  let impact: String
  let nonce: String
  let requester: PeerIdentity
  let revocationGeneration: UInt64
  let schemaVersion: Int
  let scope: String
}

private struct ClientRequest: Decodable {
  let action: String
}

private struct ApprovalReceipt: Decodable {
  let operationSHA256: String
  let publicKey: String
  let signature: String
  let status: String
}

private struct AuthorityReply: Encodable {
  let after: Int?
  let before: Int
  let consentConsumed: Bool
  let generation: String
  let scope: String
  let status: String
}

private struct PendingOperation {
  let operation: CanonicalOperation
  let canonicalBytes: Data
  let revocationGeneration: UInt64
}

private final class ShutdownFlag {
  private let lock = NSLock()
  private var requested = false
  private var approvalProcessGroup: pid_t?

  func request() {
    lock.lock()
    requested = true
    lock.unlock()
  }

  var isRequested: Bool {
    lock.lock()
    defer { lock.unlock() }
    return requested
  }

  func registerApprovalProcessGroup(_ group: pid_t) {
    lock.lock()
    approvalProcessGroup = group
    lock.unlock()
  }

  func clearApprovalProcessGroup(_ group: pid_t) {
    lock.lock()
    if approvalProcessGroup == group { approvalProcessGroup = nil }
    lock.unlock()
  }

  func reconcileApprovalProcessGroup() -> Bool {
    lock.lock()
    let group = approvalProcessGroup
    lock.unlock()
    guard let group else { return true }
    guard !processGroupExists(group) else { return false }
    clearApprovalProcessGroup(group)
    return true
  }
}

private struct ShutdownSignals {
  let flag: ShutdownFlag
  let sources: [DispatchSourceSignal]

  func cancel() {
    sources.forEach { $0.cancel() }
  }
}

private func reject(_ message: String) -> CandidateFailure {
  CandidateFailure(message)
}

private func encoded<T: Encodable>(_ value: T) throws -> Data {
  let encoder = JSONEncoder()
  encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
  return try encoder.encode(value)
}

private func secureRandomNonce() throws -> String {
  var bytes = [UInt8](repeating: 0, count: 32)
  guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else {
    throw reject("secure nonce generation unavailable")
  }
  return bytes.map { String(format: "%02x", $0) }.joined()
}

private func monotonicNow() -> UInt64 {
  DispatchTime.now().uptimeNanoseconds
}

private func checkEntry(_ path: String, directory: Bool, exactMode: mode_t? = nil) throws -> stat {
  var metadata = stat()
  guard lstat(path, &metadata) == 0 else { throw reject("missing protected entry: \(path)") }
  let expectedType = directory ? S_IFDIR : S_IFREG
  guard (metadata.st_mode & S_IFMT) == expectedType,
        metadata.st_uid == 0,
        (metadata.st_mode & 0o022) == 0,
        exactMode.map({ metadata.st_mode & 0o777 == $0 }) ?? true
  else {
    throw reject("unprotected or unexpected entry: \(path)")
  }
  try checkNoExtendedACL(path, identity: metadata)
  return metadata
}

private func checkNoExtendedACL(_ path: String, identity: stat) throws {
  errno = 0
  guard let acl = acl_get_link_np(path, ACL_TYPE_EXTENDED) else {
    let aclError = errno
    var current = stat()
    guard aclError == ENOENT,
          lstat(path, &current) == 0,
          current.st_dev == identity.st_dev,
          current.st_ino == identity.st_ino,
          (current.st_mode & S_IFMT) == (identity.st_mode & S_IFMT)
    else {
      throw reject("ACL state unavailable or path identity changed: \(path)")
    }
    return
  }
  _ = acl_free(UnsafeMutableRawPointer(acl))
  throw reject("extended ACLs are not permitted on protected entries: \(path)")
}

private func checkChildren(_ path: String, exactly names: [String]) throws {
  let actual: Set<String>
  do {
    actual = Set(try FileManager.default.contentsOfDirectory(atPath: path))
  } catch {
    throw reject("protected directory contents unavailable: \(path)")
  }
  guard actual == Set(names) else { throw reject("unexpected protected directory contents: \(path)") }
}

private func checkRootLayout() throws -> Int32 {
  _ = try checkEntry("/private", directory: true)
  var temporaryParent = stat()
  guard lstat("/private/tmp", &temporaryParent) == 0,
        (temporaryParent.st_mode & S_IFMT) == S_IFDIR,
        temporaryParent.st_uid == 0,
        temporaryParent.st_mode & 0o1777 == 0o1777
  else {
    throw reject("the temporary parent is not the expected sticky root directory")
  }
  try checkNoExtendedACL("/private/tmp", identity: temporaryParent)
  _ = try checkEntry(rootPath, directory: true, exactMode: 0o755)
  try checkChildren(rootPath, exactly: ["authority", "Approval.app", counterName])
  _ = try checkEntry(approvalPath, directory: true)
  try checkChildren(approvalPath, exactly: ["Contents"])
  _ = try checkEntry(approvalPath + "/Contents", directory: true)
  try checkChildren(approvalPath + "/Contents", exactly: ["Info.plist", "MacOS", "_CodeSignature"])
  _ = try checkEntry(approvalPath + "/Contents/MacOS", directory: true)
  try checkChildren(approvalPath + "/Contents/MacOS", exactly: ["authority-approval"])
  _ = try checkEntry(approvalPath + "/Contents/_CodeSignature", directory: true)
  try checkChildren(approvalPath + "/Contents/_CodeSignature", exactly: ["CodeResources"])
  _ = try checkEntry(approvalPath + "/Contents/Info.plist", directory: false)
  _ = try checkEntry(approvalPath + "/Contents/_CodeSignature/CodeResources", directory: false)
  _ = try checkEntry(approvalExecutable, directory: false)
  return open(rootPath, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
}

private func codeRequirement(identifier: String) throws -> SecRequirement {
  var requirement: SecRequirement?
  let status = SecRequirementCreateWithString(
    "identifier \"\(identifier)\"" as CFString,
    SecCSFlags(rawValue: 0),
    &requirement
  )
  guard status == errSecSuccess, let requirement else {
    throw reject("unable to create code requirement")
  }
  return requirement
}

private func validateSignedCode(_ code: SecStaticCode, identifier: String) throws {
  let strict = SecCSFlags(rawValue: 1 << 4)
  guard SecStaticCodeCheckValidity(code, strict, try codeRequirement(identifier: identifier)) == errSecSuccess else {
    throw reject("code signature or identifier validation failed: \(identifier)")
  }

  var information: CFDictionary?
  guard SecCodeCopySigningInformation(code, SecCSFlags(rawValue: 1 << 1), &information) == errSecSuccess,
        let information
  else {
    throw reject("code signing information unavailable: \(identifier)")
  }
  let values = information as NSDictionary
  guard let flags = values[kSecCodeInfoFlags as String] as? NSNumber,
        flags.uint32Value & 0x0001_0000 != 0
  else {
    throw reject("hardened runtime flag missing: \(identifier)")
  }
}

private func validateAuthorityCode() throws {
  var buffer = [CChar](repeating: 0, count: Int(MAXPATHLEN))
  let length = proc_pidpath(getpid(), &buffer, UInt32(buffer.count))
  guard length > 0 else { throw reject("authority executable path unavailable") }
  let runningPath = String(cString: buffer)
  guard runningPath == authorityPath else { throw reject("authority executable is not at the protected path") }
  _ = try checkEntry(authorityPath, directory: false)

  var dynamicCode: SecCode?
  guard SecCodeCopySelf(SecCSFlags(rawValue: 0), &dynamicCode) == errSecSuccess,
        let dynamicCode
  else {
    throw reject("authority code identity unavailable")
  }
  var staticCode: SecStaticCode?
  guard SecCodeCopyStaticCode(dynamicCode, SecCSFlags(rawValue: 0), &staticCode) == errSecSuccess,
        let staticCode
  else {
    throw reject("authority static code identity unavailable")
  }
  try validateSignedCode(staticCode, identifier: authorityIdentifier)
}

private func validateApprovalCode() throws {
  var staticCode: SecStaticCode?
  guard SecStaticCodeCreateWithPath(
    URL(fileURLWithPath: approvalPath) as CFURL,
    SecCSFlags(rawValue: 0),
    &staticCode
  ) == errSecSuccess, let staticCode
  else {
    throw reject("approval bundle code identity unavailable")
  }
  try validateSignedCode(staticCode, identifier: approvalIdentifier)
}

private func peerIdentity(_ socket: Int32) throws -> PeerIdentity {
  var token = audit_token_t()
  var tokenLength = socklen_t(MemoryLayout<audit_token_t>.size)
  let status = withUnsafeMutablePointer(to: &token) {
    getsockopt(socket, SOL_LOCAL, LOCAL_PEERTOKEN, $0, &tokenLength)
  }
  guard status == 0, tokenLength == MemoryLayout<audit_token_t>.size else {
    throw reject("kernel peer audit token unavailable")
  }
  let identity = PeerIdentity(
    auditSession: audit_token_to_asid(token),
    auditUser: audit_token_to_auid(token),
    effectiveGroup: audit_token_to_egid(token),
    effectiveUser: audit_token_to_euid(token),
    pid: audit_token_to_pid(token),
    pidVersion: audit_token_to_pidversion(token)
  )
  guard identity.pid > 0, identity.pidVersion > 0 else {
    throw reject("kernel peer identity is incomplete")
  }
  return identity
}

private func setSocketTimeouts(_ socket: Int32) throws {
  var timeout = timeval(tv_sec: 3, tv_usec: 0)
  guard setsockopt(socket, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size)) == 0,
        setsockopt(socket, SOL_SOCKET, SO_SNDTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size)) == 0
  else {
    throw reject("socket deadline setup failed")
  }
  var noSignal: Int32 = 1
  guard setsockopt(socket, SOL_SOCKET, SO_NOSIGPIPE, &noSignal, socklen_t(MemoryLayout<Int32>.size)) == 0 else {
    throw reject("socket SIGPIPE protection unavailable")
  }
}

private func setCloseOnExec(_ descriptor: Int32) throws {
  let flags = fcntl(descriptor, F_GETFD)
  guard flags >= 0, fcntl(descriptor, F_SETFD, flags | FD_CLOEXEC) == 0 else {
    throw reject("descriptor close-on-exec setup failed")
  }
}

private func readLine(
  _ socket: Int32,
  deadline: UInt64,
  shutdown: ShutdownFlag,
  limit: Int = 4096
) throws -> Data {
  var result = Data()
  var byte: UInt8 = 0
  while result.count <= limit {
    guard !shutdown.isRequested else { throw reject("authority shutdown interrupted client input") }
    let now = monotonicNow()
    guard now < deadline else { throw reject("client request admission deadline expired") }
    let remaining = deadline - now
    let timeout = Int32(min((remaining + 999_999) / 1_000_000, UInt64(Int32.max)))
    var descriptor = pollfd(fd: socket, events: Int16(POLLIN | POLLHUP), revents: 0)
    let ready = poll(&descriptor, 1, timeout)
    if ready < 0 && errno == EINTR { continue }
    guard ready > 0,
          descriptor.revents & Int16(POLLIN | POLLHUP) != 0,
          descriptor.revents & Int16(POLLERR | POLLNVAL) == 0
    else {
      throw reject("client request admission deadline or socket failed")
    }
    let count = recv(socket, &byte, 1, 0)
    if count < 0 && errno == EINTR { continue }
    guard count == 1 else { throw reject("client request ended before newline") }
    guard monotonicNow() < deadline else { throw reject("client request admission deadline expired") }
    if byte == 0x0a { return result }
    result.append(byte)
  }
  throw reject("client request exceeded its fixed limit")
}

private func writeAll(_ descriptor: Int32, data: Data) throws {
  try data.withUnsafeBytes { bytes in
    guard let base = bytes.baseAddress else { throw reject("empty protocol message") }
    var offset = 0
    while offset < bytes.count {
      let amount = write(descriptor, base.advanced(by: offset), bytes.count - offset)
      if amount < 0 && errno == EINTR { continue }
      guard amount > 0 else { throw reject("protocol write failed") }
      offset += amount
    }
  }
}

private func sendLine<T: Encodable>(_ socket: Int32, value: T) throws {
  var data = try encoded(value)
  data.append(0x0a)
  try writeAll(socket, data: data)
}

private func parseRequest(_ bytes: Data) throws -> ClientRequest {
  guard let value = try JSONSerialization.jsonObject(with: bytes) as? [String: Any],
        Set(value.keys) == ["action"],
        let action = value["action"] as? String,
        action == "requestSyntheticCounterIncrement" || action == "revokePendingConsent"
  else {
    throw reject("unsupported authority request")
  }
  return ClientRequest(action: action)
}

private func readCounter(directory: Int32) throws -> (value: Int, identity: stat) {
  let descriptor = openat(directory, counterName, O_RDONLY | O_NOFOLLOW | O_CLOEXEC)
  guard descriptor >= 0 else { throw reject("prepared synthetic counter unavailable") }
  defer { _ = close(descriptor) }
  var metadata = stat()
  guard fstat(descriptor, &metadata) == 0,
        (metadata.st_mode & S_IFMT) == S_IFREG,
        metadata.st_uid == 0,
        metadata.st_mode & 0o777 == 0o600
  else {
    throw reject("synthetic counter is not a protected regular file")
  }
  try checkNoExtendedACL(rootPath + "/" + counterName, identity: metadata)
  var buffer = [UInt8](repeating: 0, count: 16)
  let amount = read(descriptor, &buffer, buffer.count)
  guard amount == 2, buffer[1] == 0x0a else {
    throw reject("synthetic counter record is malformed")
  }
  let value: Int
  switch buffer[0] {
  case UInt8(ascii: "0"):
    value = 0
  case UInt8(ascii: "1"):
    value = 1
  default:
    throw reject("synthetic counter is outside its fixed 0-or-1 state space")
  }
  return (value, metadata)
}

private func writeCounterOnce(directory: Int32, original: stat, nonce: String) throws {
  let current = try readCounter(directory: directory)
  guard current.value == 0,
        current.identity.st_dev == original.st_dev,
        current.identity.st_ino == original.st_ino
  else {
    throw reject("synthetic counter changed before consent consumption")
  }
  let temporaryName = ".counter-\(nonce).pending"
  let descriptor = openat(
    directory,
    temporaryName,
    O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC,
    0o600
  )
  guard descriptor >= 0 else { throw reject("synthetic counter staging file unavailable") }
  var temporaryMetadata = stat()
  var temporaryIdentity: (dev_t, ino_t)?
  var renamed = false
  defer {
    if !renamed, let temporaryIdentity {
      var current = stat()
      if fstatat(directory, temporaryName, &current, AT_SYMLINK_NOFOLLOW) == 0,
         (current.st_mode & S_IFMT) == S_IFREG,
         current.st_uid == 0,
         current.st_dev == temporaryIdentity.0,
         current.st_ino == temporaryIdentity.1
      {
        _ = unlinkat(directory, temporaryName, 0)
      }
    }
    _ = close(descriptor)
  }

  guard fstat(descriptor, &temporaryMetadata) == 0,
        (temporaryMetadata.st_mode & S_IFMT) == S_IFREG,
        temporaryMetadata.st_uid == 0,
        temporaryMetadata.st_mode & 0o777 == 0o600
  else {
    throw reject("synthetic counter staging file verification failed")
  }
  try checkNoExtendedACL(rootPath + "/" + temporaryName, identity: temporaryMetadata)
  temporaryIdentity = (temporaryMetadata.st_dev, temporaryMetadata.st_ino)
  try writeAll(descriptor, data: Data("1\n".utf8))
  guard fsync(descriptor) == 0,
        fstat(descriptor, &temporaryMetadata) == 0,
        temporaryMetadata.st_dev == temporaryIdentity?.0,
        temporaryMetadata.st_ino == temporaryIdentity?.1,
        temporaryMetadata.st_uid == 0,
        temporaryMetadata.st_mode & 0o777 == 0o600
  else {
    throw reject("synthetic counter staging file verification failed")
  }
  var currentPathMetadata = stat()
  guard fstatat(directory, counterName, &currentPathMetadata, AT_SYMLINK_NOFOLLOW) == 0,
        currentPathMetadata.st_dev == original.st_dev,
        currentPathMetadata.st_ino == original.st_ino,
        renameat(directory, temporaryName, directory, counterName) == 0
  else {
    throw reject("synthetic counter changed before atomic replacement")
  }
  renamed = true
  guard fsync(directory) == 0 else {
    throw reject("synthetic counter outcome is unknown after replacement")
  }
  let updated = try readCounter(directory: directory)
  guard updated.value == 1 else { throw reject("synthetic counter result is unknown") }
}

private func makePipe() throws -> [Int32] {
  var descriptors: [Int32] = [-1, -1]
  guard pipe(&descriptors) == 0 else { throw reject("approval pipe setup failed") }
  for descriptor in descriptors {
    let flags = fcntl(descriptor, F_GETFD)
    guard flags >= 0, fcntl(descriptor, F_SETFD, flags | FD_CLOEXEC) == 0 else {
      _ = close(descriptors[0])
      _ = close(descriptors[1])
      throw reject("approval pipe close-on-exec setup failed")
    }
  }
  return descriptors
}

private func launchApproval(
  _ operationBytes: Data,
  launchDeadline: UInt64,
  operationDeadline: UInt64,
  shutdown: ShutdownFlag
) throws -> ApprovalReceipt {
  guard monotonicNow() < launchDeadline, monotonicNow() < operationDeadline, !shutdown.isRequested else {
    throw reject("approval UI launch deadline expired")
  }
  try validateApprovalCode()
  guard monotonicNow() < launchDeadline, monotonicNow() < operationDeadline, !shutdown.isRequested else {
    throw reject("approval UI launch deadline expired")
  }
  var input = try makePipe()
  var output = try makePipe()
  defer {
    for descriptor in [input[0], input[1], output[0], output[1]] where descriptor >= 0 {
      _ = close(descriptor)
    }
  }

  var actions: posix_spawn_file_actions_t?
  guard posix_spawn_file_actions_init(&actions) == 0 else { throw reject("approval spawn actions unavailable") }
  defer { _ = posix_spawn_file_actions_destroy(&actions) }
  guard posix_spawn_file_actions_adddup2(&actions, input[0], STDIN_FILENO) == 0,
        posix_spawn_file_actions_adddup2(&actions, output[1], STDOUT_FILENO) == 0,
        posix_spawn_file_actions_addopen(&actions, STDERR_FILENO, "/dev/null", O_WRONLY, 0) == 0,
        posix_spawn_file_actions_addclose(&actions, input[0]) == 0,
        posix_spawn_file_actions_addclose(&actions, input[1]) == 0,
        posix_spawn_file_actions_addclose(&actions, output[0]) == 0,
        posix_spawn_file_actions_addclose(&actions, output[1]) == 0
  else {
    throw reject("approval pipe actions failed")
  }

  var attributes: posix_spawnattr_t?
  guard posix_spawnattr_init(&attributes) == 0 else { throw reject("approval spawn attributes unavailable") }
  defer { _ = posix_spawnattr_destroy(&attributes) }
  // Exec the fixed NSApp binary in its own broker-owned group; no open/launchd handoff.
  let flags = Int16(POSIX_SPAWN_SETPGROUP)
  guard posix_spawnattr_setflags(&attributes, flags) == 0,
        posix_spawnattr_setpgroup(&attributes, 0) == 0
  else {
    throw reject("approval child containment setup failed")
  }

  let arguments = [approvalExecutable]
  var argv = arguments.map { strdup($0) }
  argv.append(nil)
  defer { for value in argv { if let value { free(value) } } }
  var environment = [strdup("PATH=/usr/bin:/bin"), nil]
  defer { if let value = environment[0] { free(value) } }
  var child: pid_t = 0
  let spawnStatus = approvalExecutable.withCString { path in
    argv.withUnsafeMutableBufferPointer { argumentBuffer in
      environment.withUnsafeMutableBufferPointer { environmentBuffer in
        posix_spawn(
          &child,
          path,
          &actions,
          &attributes,
          argumentBuffer.baseAddress!,
          environmentBuffer.baseAddress!
        )
      }
    }
  }
  guard spawnStatus == 0, child > 0 else { throw reject("approval UI launch failed") }
  shutdown.registerApprovalProcessGroup(child)
  var childNeedsCleanup = true
  defer {
    if childNeedsCleanup {
      if terminateOwnedGroup(child) {
        shutdown.clearApprovalProcessGroup(child)
      } else {
        FileHandle.standardError.write(Data("approval process-group cleanup is incomplete\n".utf8))
      }
    }
  }
  guard monotonicNow() < launchDeadline,
        monotonicNow() < operationDeadline,
        !shutdown.isRequested
  else {
    throw reject("approval UI launch deadline expired")
  }

  _ = close(input[0])
  input[0] = -1
  _ = close(output[1])
  output[1] = -1
  try writeAll(input[1], data: operationBytes + Data([0x0a]))
  _ = close(input[1])
  input[1] = -1

  var outputBytes = Data()
  var responseLine: Data?
  var childStatus: Int32 = 0
  var childReaped = false
  var outputClosed = false
  var pollItem = pollfd(fd: output[0], events: Int16(POLLIN | POLLHUP), revents: 0)

  while monotonicNow() < operationDeadline && !shutdown.isRequested && (!childReaped || !outputClosed) {
    pollItem.revents = 0
    let pollResult = poll(&pollItem, 1, 100)
    if pollResult < 0 && errno != EINTR { break }
    if pollResult > 0 && pollItem.revents & Int16(POLLIN | POLLHUP) != 0 {
      var bytes = [UInt8](repeating: 0, count: 1024)
      let count = read(output[0], &bytes, bytes.count)
      if count == 0 {
        outputClosed = true
      } else if count > 0 {
        outputBytes.append(contentsOf: bytes.prefix(count))
        guard outputBytes.count <= 4096 else { break }
        if responseLine == nil, let newline = outputBytes.firstIndex(of: 0x0a) {
          guard newline == outputBytes.count - 1 else { break }
          responseLine = Data(outputBytes[..<newline])
        }
      } else if errno != EINTR {
        break
      }
    }
    if !childReaped {
      let waited = waitpid(child, &childStatus, WNOHANG)
      if waited == child {
        childReaped = true
      } else if waited < 0 && errno != EINTR {
        break
      }
    }
  }

  guard !shutdown.isRequested, childReaped, outputClosed, childStatus == 0,
        let responseLine,
        let receipt = try? JSONDecoder().decode(ApprovalReceipt.self, from: responseLine)
  else {
    throw reject("approval UI timed out, failed, or did not return one complete receipt")
  }
  guard terminateOwnedGroup(child) else {
    FileHandle.standardError.write(Data("approval process-group cleanup is incomplete\n".utf8))
    throw reject("approval process-group cleanup is incomplete")
  }
  shutdown.clearApprovalProcessGroup(child)
  childNeedsCleanup = false
  return receipt
}

private func installShutdownSignals() -> ShutdownSignals {
  let flag = ShutdownFlag()
  _ = signal(SIGINT, SIG_IGN)
  _ = signal(SIGTERM, SIG_IGN)
  let sources = [SIGINT, SIGTERM].map { number in
    let source = DispatchSource.makeSignalSource(signal: number, queue: .global(qos: .userInitiated))
    source.setEventHandler { flag.request() }
    source.resume()
    return source
  }
  return ShutdownSignals(flag: flag, sources: sources)
}

private func processGroupExists(_ group: pid_t) -> Bool {
  if kill(-group, 0) == 0 { return true }
  return errno != ESRCH
}

private func waitForOwnedGroupExit(_ child: pid_t, timeout: UInt64) -> Bool {
  let deadline = monotonicNow() + timeout
  var status: Int32 = 0
  while monotonicNow() < deadline {
    _ = waitpid(child, &status, WNOHANG)
    if !processGroupExists(child) { return true }
    var group = pollfd(fd: -1, events: 0, revents: 0)
    _ = poll(&group, 0, 25)
  }
  return !processGroupExists(child)
}

private func terminateOwnedGroup(_ child: pid_t) -> Bool {
  guard child > 0 else { return false }
  guard processGroupExists(child) else { return true }
  _ = kill(-child, SIGTERM)
  if waitForOwnedGroupExit(child, timeout: 1_000_000_000) { return true }
  _ = kill(-child, SIGKILL)
  return waitForOwnedGroupExit(child, timeout: 1_000_000_000)
}

private func verifyReceipt(_ receipt: ApprovalReceipt, for pending: PendingOperation) -> Bool {
  guard receipt.status == "approved",
        let publicKeyData = Data(base64Encoded: receipt.publicKey),
        let signature = Data(base64Encoded: receipt.signature)
  else {
    return false
  }
  let digest = Data(SHA256.hash(data: pending.canonicalBytes)).map { String(format: "%02x", $0) }.joined()
  guard receipt.operationSHA256 == digest else { return false }

  let attributes: [String: Any] = [
    kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
    kSecAttrKeyClass as String: kSecAttrKeyClassPublic,
    kSecAttrKeySizeInBits as String: 256,
  ]
  var error: Unmanaged<CFError>?
  guard let publicKey = SecKeyCreateWithData(publicKeyData as CFData, attributes as CFDictionary, &error),
        SecKeyIsAlgorithmSupported(publicKey, .verify, .ecdsaSignatureMessageX962SHA256)
  else {
    _ = error?.takeRetainedValue()
    return false
  }
  var verifyError: Unmanaged<CFError>?
  let verified = SecKeyVerifySignature(
    publicKey,
    .ecdsaSignatureMessageX962SHA256,
    pending.canonicalBytes as CFData,
    signature as CFData,
    &verifyError
  )
  _ = verifyError?.takeRetainedValue()
  return verified
}

private final class Authority {
  private let lock = NSLock()
  private let directory: Int32
  private let counterBaseline: stat
  private let shutdown: ShutdownFlag
  private let generation = UUID().uuidString.lowercased()
  private var revocationGeneration: UInt64 = 0
  private var pending: PendingOperation?
  private var operationUsed = false

  init(directory: Int32, counterBaseline: stat, shutdown: ShutdownFlag) {
    self.directory = directory
    self.counterBaseline = counterBaseline
    self.shutdown = shutdown
  }

  func hasConsumedOperation() -> Bool {
    lock.lock()
    defer { lock.unlock() }
    return operationUsed
  }

  private func reply(_ socket: Int32, status: String, before: Int, after: Int?, consumed: Bool) throws {
    try sendLine(socket, value: AuthorityReply(
      after: after,
      before: before,
      consentConsumed: consumed,
      generation: generation,
      scope: operationScope,
      status: status
    ))
  }

  func handle(_ socket: Int32, admissionDeadline: UInt64) {
    defer { _ = close(socket) }
    do {
      try setSocketTimeouts(socket)
      let identity = try peerIdentity(socket)
      guard identity.effectiveUser != 0 else {
        try reply(socket, status: "unavailable", before: 0, after: 0, consumed: false)
        return
      }
      let request = try parseRequest(readLine(socket, deadline: admissionDeadline, shutdown: shutdown))
      guard monotonicNow() < admissionDeadline, !shutdown.isRequested else {
        try reply(socket, status: "unavailable", before: 0, after: 0, consumed: false)
        return
      }
      if request.action == "revokePendingConsent" {
        lock.lock()
        if pending != nil { revocationGeneration &+= 1 }
        lock.unlock()
        try reply(socket, status: "revocation-recorded", before: 0, after: 0, consumed: false)
        return
      }

      let counter = try readCounter(directory: directory)
      guard counter.value == 0,
            counter.identity.st_dev == counterBaseline.st_dev,
            counter.identity.st_ino == counterBaseline.st_ino
      else {
        try reply(socket, status: "unavailable", before: counter.value, after: counter.value, consumed: false)
        return
      }
      let pendingOperation = try createPending(identity: identity, admissionDeadline: admissionDeadline)

      try reply(
        socket,
        status: "awaiting-canonical-consent",
        before: 0,
        after: 0,
        consumed: false
      )
      let receipt: ApprovalReceipt
      do {
        receipt = try launchApproval(
          pendingOperation.canonicalBytes,
          launchDeadline: admissionDeadline,
          operationDeadline: pendingOperation.operation.expiresAtMonotonicNanoseconds,
          shutdown: shutdown
        )
      } catch {
        try consumeWithoutEffect(pendingOperation)
        try reply(socket, status: "unavailable", before: 0, after: 0, consumed: true)
        return
      }
      let approved = verifyReceipt(receipt, for: pendingOperation)
      let status = try consume(pendingOperation, receiptIsValid: approved)
      switch status {
      case .approved:
        try reply(socket, status: "approved", before: 0, after: 1, consumed: true)
      case .denied:
        try reply(socket, status: "denied", before: 0, after: 0, consumed: true)
      case .expired:
        try reply(socket, status: "expired", before: 0, after: 0, consumed: true)
      case .revoked:
        try reply(socket, status: "revoked", before: 0, after: 0, consumed: true)
      case .replayedOrMutated:
        try reply(socket, status: "denied-replay-or-mutated-consent", before: 0, after: 0, consumed: true)
      case .unknown:
        try reply(socket, status: "effect-outcome-unknown", before: 0, after: nil, consumed: true)
      }
    } catch {
      try? reply(socket, status: "unavailable", before: 0, after: 0, consumed: false)
    }
  }

  private func createPending(identity: PeerIdentity, admissionDeadline: UInt64) throws -> PendingOperation {
    lock.lock()
    defer { lock.unlock() }
    guard !shutdown.isRequested, !operationUsed, pending == nil else {
      throw reject("authority is shutting down or already consumed its one operation")
    }
    let now = monotonicNow()
    guard now < admissionDeadline else { throw reject("request arrived after the admission deadline") }
    let (expiry, overflow) = now.addingReportingOverflow(operationLifetime)
    guard !overflow else { throw reject("monotonic deadline overflow") }
    let operation = CanonicalOperation(
      authorityGeneration: generation,
      expiresAtMonotonicNanoseconds: expiry,
      impact: operationImpact,
      nonce: try secureRandomNonce(),
      requester: identity,
      revocationGeneration: revocationGeneration,
      schemaVersion: 1,
      scope: operationScope
    )
    let candidate = PendingOperation(
      operation: operation,
      canonicalBytes: try encoded(operation),
      revocationGeneration: revocationGeneration
    )
    pending = candidate
    return candidate
  }

  private func consumeWithoutEffect(_ candidate: PendingOperation) throws {
    lock.lock()
    defer { lock.unlock() }
    guard pending?.operation.nonce == candidate.operation.nonce else {
      throw reject("pending operation changed")
    }
    pending = nil
    operationUsed = true
  }

  private enum Consumption {
    case approved
    case denied
    case expired
    case revoked
    case replayedOrMutated
    case unknown
  }

  private func consume(_ candidate: PendingOperation, receiptIsValid: Bool) throws -> Consumption {
    lock.lock()
    defer { lock.unlock() }
    guard let current = pending,
          !operationUsed,
          current.operation.nonce == candidate.operation.nonce,
          current.operation.authorityGeneration == candidate.operation.authorityGeneration,
          current.operation.scope == operationScope,
          current.canonicalBytes == candidate.canonicalBytes
    else {
      pending = nil
      operationUsed = true
      return .replayedOrMutated
    }
    guard receiptIsValid else {
      pending = nil
      operationUsed = true
      return .denied
    }
    guard monotonicNow() < current.operation.expiresAtMonotonicNanoseconds else {
      pending = nil
      operationUsed = true
      return .expired
    }
    guard revocationGeneration == current.revocationGeneration, !shutdown.isRequested else {
      pending = nil
      operationUsed = true
      return .revoked
    }
    pending = nil
    operationUsed = true
    do {
      try writeCounterOnce(directory: directory, original: counterBaseline, nonce: current.operation.nonce)
      return .approved
    } catch {
      return .unknown
    }
  }
}

private func createListener() throws -> (descriptor: Int32, identity: (dev_t, ino_t)) {
  var existing = stat()
  guard lstat(socketPath, &existing) != 0, errno == ENOENT else {
    throw reject("refusing to replace an existing trial socket")
  }
  let descriptor = socket(AF_UNIX, SOCK_STREAM, 0)
  guard descriptor >= 0 else { throw reject("local authority socket unavailable") }
  do {
    try setCloseOnExec(descriptor)
  } catch {
    _ = close(descriptor)
    throw error
  }
  var address = sockaddr_un()
  address.sun_family = sa_family_t(AF_UNIX)
  let pathBytes = Array(socketPath.utf8) + [0]
  guard pathBytes.count <= MemoryLayout.size(ofValue: address.sun_path) else {
    _ = close(descriptor)
    throw reject("trial socket path is too long")
  }
  withUnsafeMutableBytes(of: &address.sun_path) { destination in
    destination.copyBytes(from: pathBytes)
  }
  address.sun_len = UInt8(MemoryLayout<sockaddr_un>.size)
  let bound = withUnsafePointer(to: &address) { pointer in
    pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) {
      bind(descriptor, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
    }
  }
  guard bound == 0,
        lstat(socketPath, &existing) == 0,
        (existing.st_mode & S_IFMT) == S_IFSOCK,
        existing.st_uid == 0
  else {
    _ = close(descriptor)
    throw reject("protected trial socket setup failed")
  }
  let identity = (existing.st_dev, existing.st_ino)
  guard chmod(socketPath, 0o666) == 0,
        listen(descriptor, 4) == 0,
        lstat(socketPath, &existing) == 0,
        existing.st_dev == identity.0,
        existing.st_ino == identity.1,
        existing.st_mode & 0o777 == 0o666
  else {
    _ = close(descriptor)
    removeExactSocket(identity)
    throw reject("protected trial socket setup failed")
  }
  return (descriptor, identity)
}

private func removeExactSocket(_ identity: (dev_t, ino_t)) {
  var current = stat()
  guard lstat(socketPath, &current) == 0,
        (current.st_mode & S_IFMT) == S_IFSOCK,
        current.st_uid == 0,
        current.st_dev == identity.0,
        current.st_ino == identity.1
  else {
    return
  }
  _ = unlink(socketPath)
}

private func runAuthority() throws {
  guard geteuid() == 0 else {
    throw reject("operator-prepared trial requires root effective UID")
  }
  try validateAuthorityCode()
  let directory = try checkRootLayout()
  guard directory >= 0 else { throw reject("protected trial directory could not be opened") }
  defer { _ = close(directory) }
  let counter = try readCounter(directory: directory)
  guard counter.value == 0 else { throw reject("prepared synthetic counter is not at zero") }
  let shutdown = installShutdownSignals()
  defer { shutdown.cancel() }
  let deadline = monotonicNow() + serviceLifetime
  let listener = try createListener()
  defer {
    _ = close(listener.descriptor)
    removeExactSocket(listener.identity)
  }

  let authority = Authority(directory: directory, counterBaseline: counter.identity, shutdown: shutdown.flag)
  let workers = DispatchGroup()
  let slots = DispatchSemaphore(value: 4)
  do {
    while monotonicNow() < deadline && !shutdown.flag.isRequested && !authority.hasConsumedOperation() {
      var descriptor = pollfd(fd: listener.descriptor, events: Int16(POLLIN), revents: 0)
      let ready = poll(&descriptor, 1, 200)
      if ready < 0 && errno == EINTR { continue }
      guard ready >= 0 else { throw reject("trial listener poll failed") }
      guard ready > 0, descriptor.revents & Int16(POLLIN) != 0 else { continue }
      let client = accept(listener.descriptor, nil, nil)
      guard client >= 0 else {
        if errno == EINTR { continue }
        throw reject("trial client accept failed")
      }
      guard slots.wait(timeout: .now()) == .success else {
        _ = close(client)
        continue
      }
      do {
        try setCloseOnExec(client)
      } catch {
        slots.signal()
        _ = close(client)
        continue
      }
      workers.enter()
      DispatchQueue.global(qos: .userInitiated).async {
        defer {
          slots.signal()
          workers.leave()
        }
        authority.handle(client, admissionDeadline: deadline)
      }
    }
  } catch {
    shutdown.flag.request()
    let workersDrained = workers.wait(timeout: .now() + .seconds(5)) == .success
    let uiGroupClean = shutdown.flag.reconcileApprovalProcessGroup()
    guard workersDrained, uiGroupClean else {
      FileHandle.standardError.write(Data("owned request/UI cleanup incomplete after listener failure\n".utf8))
      throw reject("listener failed before owned requests could be reconciled")
    }
    throw error
  }

  if workers.wait(timeout: .now() + .seconds(35)) != .success {
    shutdown.flag.request()
    let workersDrained = workers.wait(timeout: .now() + .seconds(5)) == .success
    let uiGroupClean = shutdown.flag.reconcileApprovalProcessGroup()
    guard workersDrained, uiGroupClean else {
      FileHandle.standardError.write(Data("owned request/UI cleanup incomplete after drain cancellation\n".utf8))
      throw reject("bounded authority shutdown could not reconcile owned requests")
    }
    throw reject("authority canceled requests at its bounded drain deadline")
  }
  guard shutdown.flag.reconcileApprovalProcessGroup() else {
    FileHandle.standardError.write(Data("owned approval process group remains after request drain\n".utf8))
    throw reject("authority could not reconcile its approval process group")
  }
}

@main
private struct MacOSAuthorityCandidate {
  static func main() {
    guard CommandLine.arguments.count == 1 else {
      FileHandle.standardError.write(Data("the authority candidate accepts no arguments\n".utf8))
      exit(64)
    }
    do {
      try runAuthority()
    } catch {
      FileHandle.standardError.write(Data("authority candidate unavailable: \(error)\n".utf8))
      exit(70)
    }
  }
}
