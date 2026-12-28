// The only code that uses ImageCaptureCore, and thereby the only access to a camera.
import AppKit
import ImageCaptureCore
import IOKit

/// Programs that take hold of a camera. X RAW Studio's identifier is matched by its ending.
func blockingApps(_ identifiers: [String]) -> [String] {
    let names = [("com.apple.preview", "preview"), ("com.apple.photos", "photos"), ("com.apple.image_capture", "imageCapture"), ("x-raw-studio", "xRawStudio")]
    let running = identifiers.map { $0.lowercased() }
    return names.filter { n in running.contains { n.0.hasPrefix("com.") ? $0 == n.0 : $0.hasSuffix(n.0) } }.map(\.1)
}

final class AppleLink: NSObject, CameraLink, ICDeviceBrowserDelegate, ICCameraDeviceDelegate {
    static let vendorID = 0x04CB
    var session: SessionDriver!
    private let browser = ICDeviceBrowser()
    private var camera: ICCameraDevice?
    private var opened = false, catalogued = false, started = false
    private var sessionRequested = false, closeRequested = false, gone = false
    private var closeDone: ((Bool) -> Void)?
    private let log: (String) -> Void

    init(log: @escaping (String) -> Void) { self.log = log }

    private func after(_ s: Double, _ f: @escaping () -> Void) { DispatchQueue.main.asyncAfter(deadline: .now() + s, execute: f) }
    private func onMain(_ f: @escaping () -> Void) { DispatchQueue.main.async(execute: f) }
    private func errorText(_ e: Error) -> String { let n = e as NSError; return "\(n.domain) \(n.code)" }

    /// Fujifilm devices in the system's own list of USB devices. Sends nothing to any device.
    private func attachedDevices() -> Int {
        var iterator: io_iterator_t = 0
        guard IOServiceGetMatchingServices(kIOMainPortDefault, IOServiceMatching("IOUSBHostDevice"), &iterator) == KERN_SUCCESS else { return 0 }
        defer { IOObjectRelease(iterator) }
        var count = 0
        while case let device = IOIteratorNext(iterator), device != 0 {
            let vendor = IORegistryEntryCreateCFProperty(device, "idVendor" as CFString, kCFAllocatorDefault, 0)?.takeRetainedValue() as? Int
            if vendor == Self.vendorID { count += 1 }
            IOObjectRelease(device)
        }
        return count
    }

    func start() {
        let apps = blockingApps(NSWorkspace.shared.runningApplications.compactMap(\.bundleIdentifier))
        guard apps.isEmpty else { session.stop(.apps, apps.joined(separator: ",")); return }
        guard attachedDevices() <= 1 else { session.stop(.severalCameras, "more than one Fujifilm device"); return }
        browser.delegate = self
        browser.browsedDeviceTypeMask = ICDeviceTypeMask(
            rawValue: ICDeviceTypeMask.camera.rawValue | ICDeviceLocationTypeMask.local.rawValue)!
        browser.start()
        look(tries: 40)
    }

    /// macOS needs up to a few seconds to name the camera. Half a second more shows whether there is a second one.
    private func look(tries: Int) {
        guard !closeRequested else { return }
        if !candidates().isEmpty { after(0.5) { self.select() } } else if tries == 0 { select() } else { after(0.25) { self.look(tries: tries - 1) } }
    }
    private func candidates() -> [ICCameraDevice] {
        (browser.devices ?? []).compactMap { $0 as? ICCameraDevice }.filter { Int($0.usbVendorID) == Self.vendorID }
    }

    private func select() {
        guard !closeRequested else { return }
        let matches = candidates()
        guard matches.count <= 1, attachedDevices() <= 1 else { session.stop(.severalCameras, "\(matches.count) Fujifilm cameras"); return }
        guard let found = matches.first else { session.stop(.noCamera, "no Fujifilm camera found"); return }
        guard !found.hasOpenSession else { session.stop(.open, "a session is already open"); return }
        camera = found
        found.delegate = self
        sessionRequested = true
        log("OPEN session through macOS")
        found.requestOpenSession()
        after(30) { if !self.opened { self.session.stop(.open, "session did not open within 30 s") } }
    }

    private func startWhenReady() {
        guard opened, catalogued, !started, !closeRequested, let camera else { return }
        started = true
        guard camera.capabilities.contains(ICDeviceCapability.cameraDeviceCanAcceptPTPCommands.rawValue) else {
            session.stop(.open, "macOS says this camera does not accept direct commands"); return
        }
        session.begin()
    }

    // CameraLink. outData is the bare content; macOS adds the data container itself.
    func transmit(_ command: Data, _ outData: Data, reply: @escaping (Data, Data, String?) -> Void) {
        guard let camera, started, !closeRequested, !gone else { reply(Data(), Data(), "no open session"); return }
        camera.requestSendPTPCommand(command, outData: outData) { data, response, error in
            self.onMain { reply(data, response, error.map(self.errorText)) }
        }
    }

    func closeSession(_ done: @escaping (Bool) -> Void) {
        guard sessionRequested, !closeRequested, !gone, let camera else { closeRequested = true; done(true); return }
        closeRequested = true
        closeDone = done
        camera.requestCloseSession()
    }

    // Session callbacks
    func device(_ device: ICDevice, didOpenSessionWithError error: Error?) {
        onMain {
            guard !self.closeRequested else { return }
            if let error { self.session.stop(.open, "session could not be opened: \(self.errorText(error))"); return }
            self.opened = true
            self.after(60) { if !self.catalogued { self.session.stop(.open, "camera not ready within 60 s") } }
            self.startWhenReady()
        }
    }
    func deviceDidBecomeReady(withCompleteContentCatalog device: ICCameraDevice) {
        onMain { self.catalogued = true; self.startWhenReady() }
    }
    func device(_ device: ICDevice, didCloseSessionWithError error: Error?) {
        onMain {
            if self.closeRequested { self.closeDone?(error == nil); self.closeDone = nil } else {
                self.gone = true
                self.session.stop(.lost, "the session was closed from outside")
            }
        }
    }
    func device(_ device: ICDevice, didEncounterError error: Error?) {
        onMain { self.session.stop(.camera, "macOS reported a device error: \(error.map(self.errorText) ?? "unknown")") }
    }
    func didRemove(_ device: ICDevice) { onMain { self.lost() } }
    func deviceBrowser(_ browser: ICDeviceBrowser, didRemove device: ICDevice, moreGoing: Bool) {
        onMain { if device === self.camera { self.lost() } }
    }
    private func lost() {
        guard !gone else { return }
        gone = true
        if let done = closeDone { closeDone = nil; done(false) } else { session.stop(.lost, "the camera disappeared") }
    }

    // Required by Apple's protocol. No files, thumbnails or metadata are ever requested here.
    func deviceBrowser(_ browser: ICDeviceBrowser, didAdd device: ICDevice, moreComing: Bool) {}
    func cameraDevice(_ camera: ICCameraDevice, didAdd items: [ICCameraItem]) {}
    func cameraDevice(_ camera: ICCameraDevice, didRemove items: [ICCameraItem]) {}
    func cameraDevice(_ camera: ICCameraDevice, didRenameItems items: [ICCameraItem]) {}
    func cameraDevice(_ camera: ICCameraDevice, didReceiveThumbnail thumbnail: CGImage?, for item: ICCameraItem, error: Error?) {}
    func cameraDevice(_ camera: ICCameraDevice, didReceiveMetadata metadata: [AnyHashable: Any]?, for item: ICCameraItem, error: Error?) {}
    func cameraDevice(_ camera: ICCameraDevice, shouldGetThumbnailOf item: ICCameraItem) -> Bool { false }
    func cameraDevice(_ camera: ICCameraDevice, shouldGetMetadataOf item: ICCameraItem) -> Bool { false }
    func cameraDeviceDidChangeCapability(_ camera: ICCameraDevice) {}
    func cameraDevice(_ camera: ICCameraDevice, didReceivePTPEvent eventData: Data) {}
    func cameraDeviceDidRemoveAccessRestriction(_ device: ICDevice) {}
    func cameraDeviceDidEnableAccessRestriction(_ device: ICDevice) {}
}
