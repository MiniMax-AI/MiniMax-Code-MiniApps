import AVFoundation
import CoreMediaIO
import CoreVideo
import CoreImage
import ImageIO
import Foundation
import Darwin

final class StopController {
    private let lock = NSLock()
    private var requested = false
    func request() { lock.lock(); requested = true; lock.unlock() }
    var isRequested: Bool { lock.lock(); defer { lock.unlock() }; return requested }
}

final class FrameWriter: NSObject, AVCaptureVideoDataOutputSampleBufferDelegate {
    private let context = CIContext(options: [.cacheIntermediates: false])
    private let colorSpace = CGColorSpaceCreateDeviceRGB()
    private let lock = NSLock()
    private let firstFrame = DispatchSemaphore(value: 0)
    private var hasWrittenFirstFrame = false

    func captureOutput(_ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer, from connection: AVCaptureConnection) {
        guard let pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
        let image = CIImage(cvPixelBuffer: pixelBuffer)
        let options: [CIImageRepresentationOption: Any] = [kCGImageDestinationLossyCompressionQuality as CIImageRepresentationOption: 0.82]
        guard let jpeg = context.jpegRepresentation(of: image, colorSpace: colorSpace, options: options) else { return }

        lock.lock()
        defer { lock.unlock() }
        do {
            try FileHandle.standardOutput.write(contentsOf: jpeg)
            if !hasWrittenFirstFrame {
                hasWrittenFirstFrame = true
                firstFrame.signal()
            }
        } catch {
            // The parent closes stdout when its viewer disconnects.
        }
    }

    func waitForFirstFrame(timeout: TimeInterval, shouldStop: () -> Bool) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while !shouldStop() && Date() < deadline {
            if firstFrame.wait(timeout: .now() + 0.1) == .success { return true }
        }
        return false
    }
}

func setScreenCaptureDevicesAllowed(_ allowed: UInt32, address: inout CMIOObjectPropertyAddress) -> OSStatus {
    var value = allowed
    return CMIOObjectSetPropertyData(
        UInt32(kCMIOObjectSystemObject),
        &address,
        0,
        nil,
        UInt32(MemoryLayout<UInt32>.size),
        &value
    )
}

// CoreMediaIO may omit the hyphen in the USB device identifier.
func normalizedDeviceID(_ value: String) -> String {
    value.replacingOccurrences(of: "-", with: "").lowercased()
}

func runCapture() -> Int32 {
    guard CommandLine.arguments.count == 3 else {
        FileHandle.standardError.write(Data("ERR TARGET_DEVICE_REQUIRED\n".utf8))
        return 1
    }
    let targetID = normalizedDeviceID(CommandLine.arguments[1])
    let targetName = CommandLine.arguments[2]
    guard !targetID.isEmpty else { return 1 }
    var address = CMIOObjectPropertyAddress(
        mSelector: UInt32(kCMIOHardwarePropertyAllowScreenCaptureDevices),
        mScope: UInt32(kCMIOObjectPropertyScopeGlobal),
        mElement: UInt32(kCMIOObjectPropertyElementMain)
    )
    var previous: UInt32 = 0
    var propertySize = UInt32(MemoryLayout<UInt32>.size)
    let readStatus = CMIOObjectGetPropertyData(
        UInt32(kCMIOObjectSystemObject),
        &address,
        0,
        nil,
        propertySize,
        &propertySize,
        &previous
    )
    guard readStatus == noErr else {
        FileHandle.standardError.write(Data("ERR SCREEN_CAPTURE_SETTING_UNAVAILABLE\n".utf8))
        return 1
    }

    var changedSetting = false
    if previous == 0 {
        guard setScreenCaptureDevicesAllowed(1, address: &address) == noErr else {
            FileHandle.standardError.write(Data("ERR SCREEN_CAPTURE_SETTING_DENIED\n".utf8))
            return 1
        }
        changedSetting = true
    }
    defer {
        if changedSetting { _ = setScreenCaptureDevicesAllowed(previous, address: &address) }
    }

    signal(SIGTERM, SIG_IGN)
    signal(SIGINT, SIG_IGN)
    let stop = StopController()
    let signalQueue = DispatchQueue(label: "miniapp.usb.signals")
    let termSource = DispatchSource.makeSignalSource(signal: SIGTERM, queue: signalQueue)
    let interruptSource = DispatchSource.makeSignalSource(signal: SIGINT, queue: signalQueue)
    termSource.setEventHandler { stop.request() }
    interruptSource.setEventHandler { stop.request() }
    termSource.resume()
    interruptSource.resume()
    defer { termSource.cancel(); interruptSource.cancel() }

    guard AVCaptureDevice.authorizationStatus(for: .video) == .authorized else {
        FileHandle.standardError.write(Data("ERR CAMERA_PERMISSION_REQUIRED\n".utf8))
        return 1
    }

    // USB iOS screen capture is a muxed source. Ordinary external and
    // Continuity cameras must never be opened as a screen source.
    let discovery = AVCaptureDevice.DiscoverySession(
        deviceTypes: [.external],
        mediaType: .muxed,
        position: .unspecified
    )
    let deadline = Date().addingTimeInterval(5)
    var matches: [AVCaptureDevice] = []
    repeat {
        matches = discovery.devices.filter { normalizedDeviceID($0.uniqueID) == targetID }
        if !matches.isEmpty || stop.isRequested { break }
        RunLoop.current.run(until: Date().addingTimeInterval(0.2))
    } while Date() < deadline
    // Some macOS releases expose an independent CoreMediaIO UID instead of
    // the hardware UDID. In that case accept only a unique Apple muxed source
    // with the exact device name. The client still compares a real screenshot
    // before displaying any video frame. The parent allows only one USB iPhone.
    if matches.isEmpty && !targetName.isEmpty {
        matches = discovery.devices.filter {
            $0.hasMediaType(.muxed) &&
            $0.manufacturer.localizedCaseInsensitiveContains("Apple") &&
            $0.localizedName == targetName
        }
    }
    guard !stop.isRequested, matches.count == 1, let source = matches.first else {
        FileHandle.standardError.write(Data("ERR EXTERNAL_VIDEO_SOURCE_UNAVAILABLE\n".utf8))
        return 1
    }

    guard let input = try? AVCaptureDeviceInput(device: source) else {
        FileHandle.standardError.write(Data("ERR VIDEO_INPUT_UNAVAILABLE\n".utf8))
        return 1
    }

    let session = AVCaptureSession()
    session.sessionPreset = .high
    let output = AVCaptureVideoDataOutput()
    output.alwaysDiscardsLateVideoFrames = true
    output.videoSettings = [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA]
    let writer = FrameWriter()
    let frameQueue = DispatchQueue(label: "miniapp.usb.frames")
    output.setSampleBufferDelegate(writer, queue: frameQueue)

    guard session.canAddInput(input), session.canAddOutput(output) else {
        FileHandle.standardError.write(Data("ERR VIDEO_SESSION_UNAVAILABLE\n".utf8))
        return 1
    }
    session.addInput(input)
    session.addOutput(output)
    session.startRunning()
    guard session.isRunning else {
        FileHandle.standardError.write(Data("ERR VIDEO_SESSION_FAILED\n".utf8))
        return 1
    }

    guard writer.waitForFirstFrame(timeout: 8, shouldStop: { stop.isRequested }) else {
        session.stopRunning()
        FileHandle.standardError.write(Data("ERR VIDEO_FIRST_FRAME_TIMEOUT\n".utf8))
        return 1
    }

    while !stop.isRequested { Thread.sleep(forTimeInterval: 0.1) }
    session.stopRunning()
    return 0
}

exit(runCapture())
