import Foundation
import LocalAuthentication
import Security
import Darwin

private enum ProbeStatus: String, Encodable {
  case qualified
  case unavailable
  case unexpected
}

private struct Failure: Encodable, Error {
  let domain: String
  let code: Int

  init(_ error: Error) {
    let value = error as NSError
    domain = value.domain
    code = value.code
  }

  init(_ error: Unmanaged<CFError>?) {
    if let error {
      let value = error.takeRetainedValue()
      domain = CFErrorGetDomain(value) as String
      code = CFErrorGetCode(value)
    } else {
      domain = "unknown"
      code = 0
    }
  }

  init(domain: String, code: Int) {
    self.domain = domain
    self.code = code
  }
}

private struct SignatureObservation: Encodable {
  let controlVerified: Bool
  let mutatedCanonicalBytesRejected: Bool
  let privateKeyExported: Bool
}

private struct PresenceObservation: Encodable {
  let interactivityAllowed: Bool
  let operation: String
  let keySignatureAttempted: Bool
  let outcome: String
  let failure: Failure?
}

private struct FixtureObservation: Encodable {
  let currentAccountOwnsFixture: Bool
  let fixtureDirectoryIsPrivate: Bool
  let writerProcess: String
  let writerProcessInParentGroup: Bool
  let writerProcessReaped: Bool
  let codeChanged: Bool
  let stateChanged: Bool
  let cleanupComplete: Bool
}

private struct MissingCells: Encodable {
  let trustedCodeAndLoadedCode = "unqualified"
  let approvalUIAndInput = "unqualified"
  let credentials = "unqualified"
  let ipc = "unqualified"
  let canonicalPendingOperation = "unqualified"
  let consentAndRevocation = "unqualified"
}

private struct ProbeReport: Encodable {
  let schemaVersion = 1
  let mechanism = "Secure Enclave P-256 and LocalAuthentication access control"
  let scope = "synthetic native primitive feasibility only"
  let qualifiedFor = "Secure Enclave signing, noninteractive access-control evaluation, and bounded synthetic file tampering only"
  let status: ProbeStatus
  let host: String
  let secureEnclaveAvailable: Bool
  let nonPersistentCreationRequested: Bool
  let signature: SignatureObservation?
  let presence: PresenceObservation?
  let sameAccountFixtureTamper: FixtureObservation?
  let cleanup: String
  let cells = MissingCells()
  let sameAccountAdversaryGuarantee = "unqualified"
  let limitation = "The presence result is access-control evaluation, not a signature attempt; synthetic same-UID file writes do not prove trusted-side separation or operation-bound human intent."
  let failure: Failure?
}

private struct EphemeralKey {
  let key: SecKey
  let accessControl: SecAccessControl
}

private enum ProbeError: Error {
  case security(Failure)
  case fixture(cleanupComplete: Bool)
}

private let fixturePrefix = "sypi-macos-authority-probe-"
private let originalCode = Data("synthetic-code: allow\n".utf8)
private let changedCode = Data("synthetic-code: deny\n".utf8)
private let originalState = Data(#"{"syntheticApproval":false}"#.utf8)
private let changedState = Data(#"{"syntheticApproval":true}"#.utf8)

private struct TamperResult: Encodable, Decodable {
  let writerProcessInParentGroup: Bool
  let codeChanged: Bool
  let stateChanged: Bool
}

private func accessControl(_ flags: SecAccessControlCreateFlags) throws -> SecAccessControl {
  var error: Unmanaged<CFError>?
  guard let result = SecAccessControlCreateWithFlags(
    kCFAllocatorDefault,
    kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
    flags,
    &error
  ) else {
    throw ProbeError.security(Failure(error))
  }
  return result
}

private func ephemeralSecureEnclaveKey(flags: SecAccessControlCreateFlags) throws -> EphemeralKey {
  let control = try accessControl(flags)
  let attributes: [String: Any] = [
    kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
    kSecAttrKeySizeInBits as String: 256,
    kSecAttrTokenID as String: kSecAttrTokenIDSecureEnclave,
    kSecPrivateKeyAttrs as String: [
      kSecAttrIsPermanent as String: false,
      kSecAttrIsExtractable as String: false,
      kSecAttrAccessControl as String: control,
    ],
  ]
  var error: Unmanaged<CFError>?
  guard let key = SecKeyCreateRandomKey(attributes as CFDictionary, &error) else {
    throw ProbeError.security(Failure(error))
  }
  let keyAttributes = SecKeyCopyAttributes(key) as NSDictionary? ?? [:]
  let enclaveToken = keyAttributes[kSecAttrTokenID] as? String
  guard enclaveToken == (kSecAttrTokenIDSecureEnclave as String) else {
    throw ProbeError.security(Failure(domain: "Probe", code: 1))
  }
  return EphemeralKey(key: key, accessControl: control)
}

private func signatureObservation(key: SecKey) throws -> SignatureObservation {
  let message = Data(#"{"operation":"synthetic-probe","payload":{"value":"allow"}}"#.utf8)
  let mutated = Data(#"{"operation":"synthetic-probe","payload":{"value":"deny"}}"#.utf8)
  let algorithm = SecKeyAlgorithm.ecdsaSignatureMessageX962SHA256

  guard SecKeyIsAlgorithmSupported(key, .sign, algorithm),
        let publicKey = SecKeyCopyPublicKey(key)
  else {
    throw ProbeError.fixture(cleanupComplete: true)
  }

  var signError: Unmanaged<CFError>?
  guard let signature = SecKeyCreateSignature(key, algorithm, message as CFData, &signError) else {
    throw ProbeError.security(Failure(signError))
  }
  var validError: Unmanaged<CFError>?
  let controlVerified = SecKeyVerifySignature(
    publicKey,
    algorithm,
    message as CFData,
    signature,
    &validError
  )
  var mutatedError: Unmanaged<CFError>?
  let mutatedVerified = SecKeyVerifySignature(
    publicKey,
    algorithm,
    mutated as CFData,
    signature,
    &mutatedError
  )

  var exportError: Unmanaged<CFError>?
  let privateKeyExported = SecKeyCopyExternalRepresentation(key, &exportError) != nil
  _ = validError?.takeRetainedValue()
  _ = mutatedError?.takeRetainedValue()
  _ = exportError?.takeRetainedValue()

  return SignatureObservation(
    controlVerified: controlVerified,
    mutatedCanonicalBytesRejected: !mutatedVerified,
    privateKeyExported: privateKeyExported
  )
}

private func evaluatePresenceWithoutInteraction(
  accessControl: SecAccessControl
) async -> PresenceObservation {
  let context = LAContext()
  // The system evaluator must not present an authentication UI during this probe.
  context.interactionNotAllowed = true
  defer { context.invalidate() }

  do {
    let authorized = try await context.evaluateAccessControl(
      accessControl,
      operation: .useKeySign,
      localizedReason: "Synthetic macOS authority feasibility probe"
    )
    return PresenceObservation(
      interactivityAllowed: false,
      operation: "useKeySign",
      keySignatureAttempted: false,
      outcome: authorized ? "unexpectedlyAuthorized" : "refusedWithoutInteraction",
      failure: nil
    )
  } catch {
    let failure = Failure(error)
    let refusedWithoutInteraction =
      failure.domain == LAError.errorDomain && failure.code == LAError.notInteractive.rawValue
    return PresenceObservation(
      interactivityAllowed: false,
      operation: "useKeySign",
      keySignatureAttempted: false,
      outcome: refusedWithoutInteraction ? "refusedWithoutInteraction" : "unavailable",
      failure: failure
    )
  }
}

private func isRegularFileWithoutFollowingSymlinks(_ url: URL) -> Bool {
  var info = stat()
  return lstat(url.path, &info) == 0 && (info.st_mode & S_IFMT) == S_IFREG
}

private func cleanupFixture(_ root: URL) -> Bool {
  let directory = open(root.path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW)
  if directory < 0 { return errno == ENOENT }
  for name in ["synthetic-code.txt", "synthetic-state.json"] {
    if unlinkat(directory, name, 0) != 0 && errno != ENOENT {
      _ = close(directory)
      return false
    }
  }
  guard close(directory) == 0 else { return false }
  guard rmdir(root.path) == 0 || errno == ENOENT else { return false }
  var info = stat()
  return lstat(root.path, &info) != 0 && errno == ENOENT
}

private func tamperOwnedFixtureInSameAccountChild(_ root: URL) throws -> TamperResult {
  var pipeFDs: [Int32] = [-1, -1]
  guard pipe(&pipeFDs) == 0 else {
    throw ProbeError.fixture(cleanupComplete: cleanupFixture(root))
  }
  defer {
    if pipeFDs[0] >= 0 { _ = close(pipeFDs[0]) }
    if pipeFDs[1] >= 0 { _ = close(pipeFDs[1]) }
  }

  var actions: posix_spawn_file_actions_t?
  guard posix_spawn_file_actions_init(&actions) == 0 else {
    throw ProbeError.fixture(cleanupComplete: cleanupFixture(root))
  }
  defer { _ = posix_spawn_file_actions_destroy(&actions) }
  guard posix_spawn_file_actions_adddup2(&actions, pipeFDs[1], STDOUT_FILENO) == 0,
        posix_spawn_file_actions_addopen(&actions, STDIN_FILENO, "/dev/null", O_RDONLY, 0) == 0,
        posix_spawn_file_actions_addopen(&actions, STDERR_FILENO, "/dev/null", O_WRONLY, 0) == 0,
        posix_spawn_file_actions_addclose(&actions, pipeFDs[0]) == 0,
        posix_spawn_file_actions_addclose(&actions, pipeFDs[1]) == 0
  else {
    throw ProbeError.fixture(cleanupComplete: cleanupFixture(root))
  }

  let executable = URL(fileURLWithPath: CommandLine.arguments[0]).standardizedFileURL.path
  let arguments = [executable, "--tamper-owned-synthetic-fixture", root.path, String(getpgrp())]
  var argv = arguments.map { strdup($0) }
  argv.append(nil)
  defer { for value in argv { if let value { free(value) } } }
  var childPID: pid_t = 0
  let spawnStatus = executable.withCString { path in
    argv.withUnsafeMutableBufferPointer { buffer in
      posix_spawn(&childPID, path, &actions, nil, buffer.baseAddress!, environ)
    }
  }
  guard spawnStatus == 0 else {
    throw ProbeError.fixture(cleanupComplete: cleanupFixture(root))
  }
  _ = close(pipeFDs[1])
  pipeFDs[1] = -1

  var waitStatus: Int32 = 0
  var waited: pid_t = -1
  repeat {
    waited = waitpid(childPID, &waitStatus, 0)
  } while waited < 0 && errno == EINTR
  guard waited == childPID else {
    throw ProbeError.fixture(cleanupComplete: false)
  }
  let data = readPipe(pipeFDs[0])
  guard waitStatus == 0,
        let result = try? JSONDecoder().decode(TamperResult.self, from: data)
  else {
    throw ProbeError.fixture(cleanupComplete: cleanupFixture(root))
  }
  return result
}

private func readPipe(_ fd: Int32) -> Data {
  var output = Data()
  var buffer = [UInt8](repeating: 0, count: 1024)
  while true {
    let amount = buffer.withUnsafeMutableBytes {
      Darwin.read(fd, $0.baseAddress, $0.count)
    }
    if amount == 0 { return output }
    if amount < 0 {
      if errno == EINTR { continue }
      return Data()
    }
    output.append(contentsOf: buffer.prefix(amount))
    if output.count > 4096 { return Data() }
  }
}

private func mutateOwnedSyntheticFixture() throws -> FixtureObservation {
  let manager = FileManager.default
  let temporaryRoot = manager.temporaryDirectory.standardizedFileURL.resolvingSymlinksInPath()
  let root = temporaryRoot.appendingPathComponent(
    "\(fixturePrefix)\(UUID().uuidString)",
    isDirectory: true
  )
  guard root.deletingLastPathComponent() == temporaryRoot, !manager.fileExists(atPath: root.path) else {
    throw ProbeError.fixture(cleanupComplete: true)
  }

  do {
    try manager.createDirectory(
      at: root,
      withIntermediateDirectories: false,
      attributes: [.posixPermissions: 0o700]
    )
  } catch {
    throw ProbeError.fixture(cleanupComplete: cleanupFixture(root))
  }

  do {
    let attributes = try manager.attributesOfItem(atPath: root.path)
    let owner = (attributes[.ownerAccountID] as? NSNumber)?.uint32Value
    let ownedByCurrentAccount = owner == getuid()
    let privateDirectory = (attributes[.posixPermissions] as? NSNumber)?.intValue == 0o700
    let code = root.appendingPathComponent("synthetic-code.txt")
    let state = root.appendingPathComponent("synthetic-state.json")
    try originalCode.write(to: code, options: .atomic)
    try originalState.write(to: state, options: .atomic)
    let childResult = try tamperOwnedFixtureInSameAccountChild(root)
    let cleanupComplete = cleanupFixture(root)
    return FixtureObservation(
      currentAccountOwnsFixture: ownedByCurrentAccount,
      fixtureDirectoryIsPrivate: privateDirectory,
      writerProcess: "same-uid-child-in-selected-process-group",
      writerProcessInParentGroup: childResult.writerProcessInParentGroup,
      writerProcessReaped: true,
      codeChanged: childResult.codeChanged,
      stateChanged: childResult.stateChanged,
      cleanupComplete: cleanupComplete
    )
  } catch let ProbeError.fixture(cleanupComplete) {
    throw ProbeError.fixture(
      cleanupComplete: cleanupComplete && cleanupFixture(root)
    )
  } catch {
    throw ProbeError.fixture(cleanupComplete: cleanupFixture(root))
  }
}

private func tamperFixtureChild(_ path: String) -> Int32 {
  let manager = FileManager.default
  let temporaryRoot = manager.temporaryDirectory.standardizedFileURL.resolvingSymlinksInPath()
  let requestedRoot = URL(fileURLWithPath: path).standardizedFileURL
  let root = requestedRoot.resolvingSymlinksInPath()
  let suffix = String(root.lastPathComponent.dropFirst(fixturePrefix.count))
  guard requestedRoot.deletingLastPathComponent() == temporaryRoot,
        root == requestedRoot,
        root.lastPathComponent.hasPrefix(fixturePrefix),
        UUID(uuidString: suffix) != nil,
        isDirectoryWithoutFollowingSymlinks(root),
        isRegularFileWithoutFollowingSymlinks(root.appendingPathComponent("synthetic-code.txt")),
        isRegularFileWithoutFollowingSymlinks(root.appendingPathComponent("synthetic-state.json"))
  else {
    return 2
  }
  guard CommandLine.arguments.count == 4,
        let expectedGroup = Int32(CommandLine.arguments[3]),
        getpgrp() == expectedGroup
  else {
    return 2
  }
  do {
    let rootAttributes = try manager.attributesOfItem(atPath: root.path)
    guard (rootAttributes[.ownerAccountID] as? NSNumber)?.uint32Value == getuid(),
          (rootAttributes[.posixPermissions] as? NSNumber)?.intValue == 0o700
    else {
      return 2
    }
    let code = root.appendingPathComponent("synthetic-code.txt")
    let state = root.appendingPathComponent("synthetic-state.json")
    guard try Data(contentsOf: code) == originalCode,
          try Data(contentsOf: state) == originalState
    else {
      return 2
    }
    try changedCode.write(to: code, options: .atomic)
    try changedState.write(to: state, options: .atomic)
    let result = TamperResult(
      writerProcessInParentGroup: true,
      codeChanged: try Data(contentsOf: code) == changedCode,
      stateChanged: try Data(contentsOf: state) == changedState
    )
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys]
    guard let data = try? encoder.encode(result) else { return 2 }
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write(Data([0x0a]))
    return result.codeChanged && result.stateChanged ? 0 : 2
  } catch {
    return 2
  }
}

private func isDirectoryWithoutFollowingSymlinks(_ url: URL) -> Bool {
  var info = stat()
  return lstat(url.path, &info) == 0 && (info.st_mode & S_IFMT) == S_IFDIR
}

private func unavailableReport(
  failure: Failure,
  host: String,
  cleanup: String = "not-needed"
) -> ProbeReport {
  ProbeReport(
    status: .unavailable,
    host: host,
    secureEnclaveAvailable: false,
    nonPersistentCreationRequested: true,
    signature: nil,
    presence: nil,
    sameAccountFixtureTamper: nil,
    cleanup: cleanup,
    failure: failure
  )
}

private func runProbe() async -> ProbeReport {
  let host = ProcessInfo.processInfo.operatingSystemVersionString
  do {
    let controlKey = try ephemeralSecureEnclaveKey(flags: [.privateKeyUsage])
    let signature = try signatureObservation(key: controlKey.key)
    let presenceKey = try ephemeralSecureEnclaveKey(flags: [.privateKeyUsage, .userPresence])
    let presence = await evaluatePresenceWithoutInteraction(accessControl: presenceKey.accessControl)
    let fixture = try mutateOwnedSyntheticFixture()
    let unexpectedGrant = presence.outcome == "unexpectedlyAuthorized"
    let requiredControlsPassed =
      signature.controlVerified &&
      signature.mutatedCanonicalBytesRejected &&
      !signature.privateKeyExported &&
      presence.outcome == "refusedWithoutInteraction" &&
      !presence.interactivityAllowed &&
      fixture.currentAccountOwnsFixture &&
      fixture.fixtureDirectoryIsPrivate &&
      fixture.codeChanged &&
      fixture.stateChanged &&
      fixture.cleanupComplete

    return ProbeReport(
      status: requiredControlsPassed
        ? .qualified
        : (unexpectedGrant || !signature.controlVerified || !signature.mutatedCanonicalBytesRejected || signature.privateKeyExported
          ? .unexpected
          : .unavailable),
      host: host,
      secureEnclaveAvailable: true,
      nonPersistentCreationRequested: true,
      signature: signature,
      presence: presence,
      sameAccountFixtureTamper: fixture,
      cleanup: fixture.cleanupComplete ? "complete" : "incomplete",
      failure: nil
    )
  } catch let ProbeError.security(failure) {
    return unavailableReport(failure: failure, host: host)
  } catch let ProbeError.fixture(cleanupComplete) {
    return unavailableReport(
      failure: Failure(domain: "ProbeFixture", code: 1),
      host: host,
      cleanup: cleanupComplete ? "complete" : "incomplete"
    )
  } catch {
    return unavailableReport(failure: Failure(error), host: host)
  }
}

@main
private struct MacOSAuthorityProbe {
  static func main() async {
    let arguments = Array(CommandLine.arguments.dropFirst())
    if arguments.count == 3, arguments[0] == "--tamper-owned-synthetic-fixture" {
      exit(tamperFixtureChild(arguments[1]))
    }
    guard arguments.isEmpty else {
      FileHandle.standardError.write(Data("unsupported probe arguments\n".utf8))
      exit(64)
    }

    let report = await runProbe()
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys]
    guard let output = try? encoder.encode(report) else {
      FileHandle.standardError.write(Data("unable to encode probe report\n".utf8))
      exit(1)
    }
    FileHandle.standardOutput.write(output)
    FileHandle.standardOutput.write(Data([0x0a]))
    if report.status != .qualified {
      exit(report.status == .unexpected ? 3 : 2)
    }
  }
}
