import AppKit
import CryptoKit
import Foundation
import LocalAuthentication
import Security

private let operationScope = "synthetic-counter.increment-once.v1"
private let operationImpact = "If approved, requests local authentication and signs this exact one-use nonce with a nonpersistent Secure Enclave key, then atomically replaces /private/tmp/sypi-authority-trial/counter from 0 to 1 once. The secure-key signature may cause a separate system authentication prompt for this same operation. The operator-started trial creates one root-owned UNIX socket at /private/tmp/sypi-authority-trial/authority.sock for at most 85 seconds and removes only that exact socket on exit. No app-controlled file, command, provider, credential, grant, account, or network action is part of the consent. macOS authentication-subsystem side effects are OS-managed and not characterized."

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

private struct ApprovalReceipt: Encodable {
  let operationSHA256: String
  let publicKey: String
  let signature: String
  let status: String
}

private func encodeCanonical<T: Encodable>(_ value: T) throws -> Data {
  let encoder = JSONEncoder()
  encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
  return try encoder.encode(value)
}

private func readCanonicalOperation() throws -> (CanonicalOperation, Data) {
  let input = FileHandle.standardInput.readDataToEndOfFile()
  guard input.count <= 16_384,
        input.last == 0x0a,
        input.firstIndex(of: 0x0a) == input.count - 1
  else {
    throw NSError(domain: "ApprovalInput", code: 1)
  }
  let bytes = Data(input.dropLast())
  let operation = try JSONDecoder().decode(CanonicalOperation.self, from: bytes)
  let canonical = try encodeCanonical(operation)
  guard canonical == bytes,
        operation.schemaVersion == 1,
        operation.scope == operationScope,
        operation.impact == operationImpact,
        operation.nonce.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
        UUID(uuidString: operation.authorityGeneration) != nil,
        operation.requester.pid > 0,
        operation.requester.pidVersion > 0,
        operation.expiresAtMonotonicNanoseconds > DispatchTime.now().uptimeNanoseconds
  else {
    throw NSError(domain: "ApprovalInput", code: 2)
  }
  return (operation, bytes)
}

private func signatureError(_ error: Unmanaged<CFError>?) -> Error {
  guard let error else { return NSError(domain: "ApprovalSignature", code: 1) }
  return error.takeRetainedValue() as Error
}

private func createConsentSignature(
  for operation: CanonicalOperation,
  canonicalBytes: Data
) async throws -> ApprovalReceipt {
  var accessError: Unmanaged<CFError>?
  guard let accessControl = SecAccessControlCreateWithFlags(
    kCFAllocatorDefault,
    kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
    [.privateKeyUsage, .userPresence],
    &accessError
  ) else {
    throw signatureError(accessError)
  }

  let keyAttributes: [String: Any] = [
    kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
    kSecAttrKeySizeInBits as String: 256,
    kSecAttrTokenID as String: kSecAttrTokenIDSecureEnclave,
    kSecPrivateKeyAttrs as String: [
      kSecAttrIsPermanent as String: false,
      kSecAttrIsExtractable as String: false,
      kSecAttrAccessControl as String: accessControl,
    ],
  ]
  var keyError: Unmanaged<CFError>?
  guard let privateKey = SecKeyCreateRandomKey(keyAttributes as CFDictionary, &keyError),
        SecKeyIsAlgorithmSupported(privateKey, .sign, .ecdsaSignatureMessageX962SHA256),
        let publicKey = SecKeyCopyPublicKey(privateKey)
  else {
    throw signatureError(keyError)
  }

  let context = LAContext()
  context.interactionNotAllowed = false
  defer { context.invalidate() }
  let reason = "Sign this one-use synthetic counter approval (\(operation.nonce.prefix(12)))"
  _ = try await context.evaluateAccessControl(
    accessControl,
    operation: .useKeySign,
    localizedReason: reason
  )
  var signingError: Unmanaged<CFError>?
  guard let signature = SecKeyCreateSignature(
    privateKey,
    .ecdsaSignatureMessageX962SHA256,
    canonicalBytes as CFData,
    &signingError
  ), let publicKeyBytes = SecKeyCopyExternalRepresentation(publicKey, nil)
  else {
    throw signatureError(signingError)
  }

  let digest = SHA256.hash(data: canonicalBytes).map { String(format: "%02x", $0) }.joined()
  return ApprovalReceipt(
    operationSHA256: digest,
    publicKey: (publicKeyBytes as Data).base64EncodedString(),
    signature: (signature as Data).base64EncodedString(),
    status: "approved"
  )
}

private func writeReceipt(_ receipt: ApprovalReceipt) {
  let encoder = JSONEncoder()
  encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
  guard var bytes = try? encoder.encode(receipt) else { exit(70) }
  bytes.append(0x0a)
  FileHandle.standardOutput.write(bytes)
}

@MainActor
private final class ApprovalDelegate: NSObject, NSApplicationDelegate {
  private let operation: CanonicalOperation
  private let canonicalBytes: Data

  init(operation: CanonicalOperation, canonicalBytes: Data) {
    self.operation = operation
    self.canonicalBytes = canonicalBytes
  }

  func applicationDidFinishLaunching(_ notification: Notification) {
    NSApp.activate(ignoringOtherApps: true)
    let alert = NSAlert()
    alert.alertStyle = .warning
    alert.messageText = "Approve one protected synthetic operation?"
    alert.informativeText = [
      "Operation: \(operation.scope)",
      "Requester from the kernel audit token: effective UID \(operation.requester.effectiveUser), PID \(operation.requester.pid), PID version \(operation.requester.pidVersion), audit session \(operation.requester.auditSession).",
      "Authority generation: \(operation.authorityGeneration)",
      "One-use nonce: \(operation.nonce)",
      "Complete impact: \(operation.impact)",
      "The consent expires on the authority's monotonic clock; this approval cannot be replayed or reused for another scope.",
    ].joined(separator: "\n\n")
    alert.addButton(withTitle: "Approve once")
    alert.addButton(withTitle: "Deny")

    Task { @MainActor in
      let response = alert.runModal()
      guard response == .alertFirstButtonReturn else {
        writeReceipt(ApprovalReceipt(operationSHA256: "", publicKey: "", signature: "", status: "denied"))
        exit(0)
      }
      do {
        let receipt = try await createConsentSignature(for: operation, canonicalBytes: canonicalBytes)
        writeReceipt(receipt)
        exit(0)
      } catch {
        writeReceipt(ApprovalReceipt(operationSHA256: "", publicKey: "", signature: "", status: "unavailable"))
        exit(70)
      }
    }
  }
}

@main
@MainActor
private struct MacOSAuthorityApprovalCandidate {
  static func main() {
    do {
      let (operation, canonicalBytes) = try readCanonicalOperation()
      let application = NSApplication.shared
      application.setActivationPolicy(.regular)
      let delegate = ApprovalDelegate(operation: operation, canonicalBytes: canonicalBytes)
      application.delegate = delegate
      application.run()
    } catch {
      FileHandle.standardError.write(Data("approval candidate unavailable: \(error)\n".utf8))
      exit(70)
    }
  }
}
