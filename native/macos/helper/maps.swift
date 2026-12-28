// Maps, place search and place names with Apple's own frameworks. Started as `filmsimulationstudio-helper --maps`, and only after
// the user has agreed that coordinates and search words are sent to Apple.
//
// One JSON object per line on stdin, one answer per request on stdout:
//   {"id":1,"op":"snapshot","latitude":…,"longitude":…,"zoom":…,"width":…,"height":…,"file":"/new/file.jpg"}  -> {"id":1,"ok":true}
//   {"id":2,"op":"search","text":"…"}  -> {"id":2,"ok":true,"places":[{"name","detail","latitude","longitude"}]}
//   {"id":3,"op":"name","latitude":…,"longitude":…,"locale":"de"}  -> {"id":3,"ok":true,"name":["Brandenburg Gate","Berlin","Germany"]}
//   {"id":4,"op":"cancel","request":2}                   -> no answer of its own; request 2 ends with "cancelled"
// or {"id":…,"ok":false,"error":"<MapsProblem>"}. Nothing is repeated here: whoever asks decides whether to ask again.
// Nothing is logged, and an answer never repeats what was asked for.
import AppKit
import CoreLocation
import MapKit

enum MapsProblem: String, Error {
  case invalid, busy, network, throttled, notFound, cancelled, timeout, write, failed
}

enum MapsOperation: Equatable {
  case snapshot(latitude: Double, longitude: Double, zoom: Int, width: Int, height: Int, file: String)
  case search(text: String)
  case name(latitude: Double, longitude: Double, locale: String)
  case cancel(request: Int)
}

struct MapsRequest: Equatable {
  let id: Int
  let operation: MapsOperation
}

// MARK: - Reading and writing

/// Exactly the fields of the operation, each with a sensible value; anything else is refused.
func parseMapsRequest(_ line: String) -> Result<MapsRequest, MapsProblem> {
  guard let object = (try? JSONSerialization.jsonObject(with: Data(line.utf8))) as? [String: Any] else { return .failure(.invalid) }
  func number(_ name: String, _ range: ClosedRange<Double>) -> Double? {
    guard let value = object[name] as? NSNumber, CFGetTypeID(value) != CFBooleanGetTypeID(), range.contains(value.doubleValue) else { return nil }
    return value.doubleValue
  }
  func integer(_ name: String, _ range: ClosedRange<Double>) -> Int? { number(name, range).flatMap { Int(exactly: $0) } }
  func string(_ name: String, _ limit: Int) -> String? {
    guard let value = object[name] as? String, !value.isEmpty, value.utf8.count <= limit else { return nil }
    return value
  }
  func only(_ names: String...) -> Bool { Set(object.keys) == Set(names + ["id", "op"]) }

  guard let id = integer("id", 1...1e9), let op = object["op"] as? String else { return .failure(.invalid) }
  let latitude = number("latitude", -90...90), longitude = number("longitude", -180...180)
  var operation: MapsOperation?
  switch op {
  case "snapshot" where only("latitude", "longitude", "zoom", "width", "height", "file"):
    if let latitude, let longitude, let zoom = integer("zoom", 2...19), let width = integer("width", 50...1024), let height = integer("height", 50...1024),
       let file = string("file", 4096), file.hasPrefix("/"), file.hasSuffix(".jpg") {
      operation = .snapshot(latitude: latitude, longitude: longitude, zoom: zoom, width: width, height: height, file: file)
    }
  case "search" where only("text"):
    if let text = string("text", 800) { operation = .search(text: text) }
  case "name" where only("latitude", "longitude", "locale"):
    if let latitude, let longitude, let locale = string("locale", 40) { operation = .name(latitude: latitude, longitude: longitude, locale: locale) }
  case "cancel" where only("request"):
    if let request = integer("request", 1...1e9) { operation = .cancel(request: request) }
  default: break
  }
  return operation.map { .success(MapsRequest(id: id, operation: $0)) } ?? .failure(.invalid)
}

/// The id of a line that was refused, so that nobody waits for the answer; 0 when there is none.
func mapsRequestId(_ line: String) -> Int {
  ((try? JSONSerialization.jsonObject(with: Data(line.utf8))) as? [String: Any])?["id"] as? Int ?? 0
}

func mapsAnswer(_ id: Int, _ result: Result<[String: Any], MapsProblem>) -> String {
  var object: [String: Any] = ["id": id]
  switch result {
  case .success(let fields):
    object.merge(fields) { own, _ in own }
    object["ok"] = true
  case .failure(let problem):
    object["ok"] = false
    object["error"] = problem.rawValue
  }
  return String(decoding: (try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])) ?? Data(), as: UTF8.self)
}

/// Apple says "network" for several things, among them too many questions in a short time.
func mapsProblem(_ error: Error?) -> MapsProblem {
  switch error {
  case let own as MapsProblem: return own
  case let error as MKError:
    switch error.code {
    case .loadingThrottled: return .throttled
    case .placemarkNotFound, .directionsNotFound: return .notFound
    case .serverFailure: return .network
    default: return .failed
    }
  case let error as CLError:
    switch error.code {
    case .network: return .network
    case .geocodeFoundNoResult, .geocodeFoundPartialResult: return .notFound
    case .geocodeCanceled: return .cancelled
    default: return .failed
    }
  case is URLError: return .network
  default: return .failed
  }
}

/// The piece of the world that `width` x `height` points show at a zoom level: at 0 the world is 256 points wide. The page counts the same way.
func mapRect(latitude: Double, longitude: Double, zoom: Int, width: Int, height: Int) -> MKMapRect {
  let middle = MKMapPoint(CLLocationCoordinate2D(latitude: min(85, max(-85, latitude)), longitude: longitude))
  let perPoint = MKMapSize.world.width / (256 * pow(2, Double(zoom)))
  let size = MKMapSize(width: Double(width) * perPoint, height: Double(height) * perPoint)
  return MKMapRect(origin: MKMapPoint(x: middle.x - size.width / 2, y: middle.y - size.height / 2), size: size)
}

/// Without empty and repeated parts: a village can have the name of its municipality.
func nameParts(_ parts: [String?]) -> [String] {
  parts.reduce(into: []) { list, part in
    if let part, !part.isEmpty, !list.contains(part) { list.append(part) }
  }
}

// MARK: - Asking Apple (all on the main thread)

private let maxResults = 8
private let timeLimit = 15.0
private let maxRunning = 4

private final class MapsService {
  private var running: [Int: () -> Void] = [:] // how to stop them

  func handle(_ request: MapsRequest) {
    let id = request.id
    if case .cancel(let other) = request.operation { return finish(other, .failure(.cancelled)) }
    guard running[id] == nil, running.count < maxRunning else { return reply(mapsAnswer(id, .failure(.busy))) }
    running[id] = {}
    let stop: () -> Void
    switch request.operation {
    case .snapshot(let latitude, let longitude, let zoom, let width, let height, let file):
      let options = MKMapSnapshotter.Options()
      options.mapRect = mapRect(latitude: latitude, longitude: longitude, zoom: zoom, width: width, height: height)
      options.size = NSSize(width: width, height: height)
      options.appearance = NSAppearance(named: .darkAqua)
      let snapshotter = MKMapSnapshotter(options: options)
      snapshotter.start(with: .main) { snapshot, error in
        self.finish(id) { snapshot.map { snapshot in write(snapshot.image, to: file) } ?? .failure(mapsProblem(error)) }
      }
      stop = snapshotter.cancel
    case .search(let text):
      let query = MKLocalSearch.Request()
      query.naturalLanguageQuery = text
      let search = MKLocalSearch(request: query)
      search.start { response, error in
        let places = response?.mapItems.prefix(maxResults).map(describe) ?? []
        self.finish(id, places.isEmpty ? .failure(error == nil ? .notFound : mapsProblem(error)) : .success(["places": places]))
      }
      stop = search.cancel
    case .name(let latitude, let longitude, let locale):
      stop = findName(CLLocation(latitude: latitude, longitude: longitude), Locale(identifier: locale)) { name, error in
        self.finish(id, name.isEmpty ? .failure(error == nil ? .notFound : mapsProblem(error)) : .success(["name": name]))
      }
    case .cancel: return
    }
    if running[id] != nil { running[id] = stop }
    DispatchQueue.main.asyncAfter(deadline: .now() + timeLimit) { self.finish(id, .failure(.timeout)) }
  }

  /// Answers once; what comes later, after a timeout for example, counts no more.
  private func finish(_ id: Int, _ result: () -> Result<[String: Any], MapsProblem>) {
    guard let stop = running.removeValue(forKey: id) else { return }
    let answer = result()
    if case .failure = answer { stop() }
    reply(mapsAnswer(id, answer))
  }
  private func finish(_ id: Int, _ result: Result<[String: Any], MapsProblem>) { finish(id) { result } }
}

private func write(_ image: NSImage, to file: String) -> Result<[String: Any], MapsProblem> {
  guard let picture = image.cgImage(forProposedRect: nil, context: nil, hints: nil),
        let data = NSBitmapImageRep(cgImage: picture).representation(using: .jpeg, properties: [.compressionFactor: 0.9]),
        (try? data.write(to: URL(fileURLWithPath: file), options: .withoutOverwriting)) != nil else { return .failure(.write) }
  return .success([:])
}

private func describe(_ item: MKMapItem) -> [String: Any] {
  let coordinate: CLLocationCoordinate2D
  var detail: String?
  #if compiler(>=6.2)
  if #available(macOS 26, *) {
    coordinate = item.location.coordinate
    detail = item.address?.fullAddress
  } else {
    coordinate = item.placemark.coordinate
    detail = item.placemark.title
  }
  #else
  coordinate = item.placemark.coordinate
  detail = item.placemark.title
  #endif
  let name = item.name ?? detail ?? ""
  if detail == name { detail = nil }
  return ["name": name, "detail": detail ?? "", "latitude": coordinate.latitude, "longitude": coordinate.longitude]
}

/// CLGeocoder is deprecated from macOS 26 on, where MapKit does this. @returns how to stop it
private func findName(_ location: CLLocation, _ locale: Locale, _ done: @escaping ([String], Error?) -> Void) -> () -> Void {
  #if compiler(>=6.2)
  if #available(macOS 26, *) {
    guard let request = MKReverseGeocodingRequest(location: location) else {
      done([], MapsProblem.failed)
      return {}
    }
    request.preferredLocale = locale
    request.getMapItems { items, error in
      DispatchQueue.main.async {
        let item = items?.first
        done(nameParts([item?.name, item?.addressRepresentations?.cityName, item?.addressRepresentations?.regionName]), error)
      }
    }
    return request.cancel
  }
  #endif
  let geocoder = CLGeocoder()
  geocoder.reverseGeocodeLocation(location, preferredLocale: locale) { placemarks, error in
    let place = placemarks?.first
    done(nameParts([place?.name, place?.locality, place?.country]), error)
  }
  return geocoder.cancelGeocode
}

/// Runs until stdin ends.
func runMaps() -> Never {
  let service = MapsService()
  Thread.detachNewThread {
    while let line = readLine(strippingNewline: true) {
      switch parseMapsRequest(line) {
      case .success(let request): DispatchQueue.main.async { service.handle(request) }
      case .failure(let problem): reply(mapsAnswer(mapsRequestId(line), .failure(problem)))
      }
    }
    exit(0)
  }
  RunLoop.main.run()
  exit(0)
}
