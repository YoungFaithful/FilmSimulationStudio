// `filmsimulationstudio-helper --selftest`: reading requests, writing answers and the arithmetic of the maps. Uses no network.
import CoreLocation
import MapKit

func runSelftest() -> Bool {
  var passed = 0, failed = 0
  func expect(_ condition: Bool, _ what: String) {
    if condition { passed += 1 } else { failed += 1; print("FAILED: \(what)") }
  }
  func parsed(_ line: String) -> MapsOperation? { try? parseMapsRequest(line).get().operation }

  let snapshot = #"{"id":1,"op":"snapshot","latitude":52.5163,"longitude":13.3777,"zoom":13,"width":264,"height":150,"file":"/tmp/a.jpg"}"#
  expect(parsed(snapshot) == .snapshot(latitude: 52.5163, longitude: 13.3777, zoom: 13, width: 264, height: 150, file: "/tmp/a.jpg"), "snapshot")
  expect(parsed(#"{"id":2,"op":"search","text":"Kölner Dom"}"#) == .search(text: "Kölner Dom"), "search")
  expect(parsed(#"{"id":3,"op":"name","latitude":-33.8568,"longitude":151.2153,"locale":"en"}"#) == .name(latitude: -33.8568, longitude: 151.2153, locale: "en"), "name")
  expect(parsed(#"{"id":4,"op":"cancel","request":2}"#) == .cancel(request: 2), "cancel")

  let refused = [
    "no JSON": "name 1 2", "no object": "[1]", "no id": #"{"op":"cancel","request":2}"#, "id is text": #"{"id":"1","op":"cancel","request":2}"#,
    "id 0": #"{"id":0,"op":"cancel","request":2}"#, "unknown operation": #"{"id":1,"op":"route"}"#,
    "a field too many": #"{"id":4,"op":"cancel","request":2,"more":1}"#, "a field missing": #"{"id":3,"op":"name","latitude":1,"longitude":2}"#,
    "latitude out of range": #"{"id":3,"op":"name","latitude":91,"longitude":2,"locale":"en"}"#, "latitude is a truth value": #"{"id":3,"op":"name","latitude":true,"longitude":2,"locale":"en"}"#,
    "empty search": #"{"id":2,"op":"search","text":""}"#, "long search": #"{"id":2,"op":"search","text":"\#(String(repeating: "x", count: 801))"}"#,
    "zoom between levels": snapshot.replacingOccurrences(of: ":13,\"w", with: ":13.5,\"w"), "zoom too large": snapshot.replacingOccurrences(of: ":13,\"w", with: ":20,\"w"),
    "huge picture": snapshot.replacingOccurrences(of: "264", with: "5000"), "relative path": snapshot.replacingOccurrences(of: "/tmp/a", with: "a"),
    "another kind of file": snapshot.replacingOccurrences(of: ".jpg", with: ".app"),
  ]
  for (what, line) in refused { expect(parseMapsRequest(line) == .failure(.invalid), what) }
  expect(mapsRequestId(#"{"id":7,"op":"route"}"#) == 7 && mapsRequestId("nonsense") == 0, "id of a refused line")

  expect(mapsAnswer(1, .success([:])) == #"{"id":1,"ok":true}"#, "plain answer")
  expect(mapsAnswer(3, .success(["name": ["Größe \"A\"\nB", "Zürich"]])) == #"{"id":3,"name":["Größe \"A\"\nB","Zürich"],"ok":true}"#, "names with quotes and line breaks stay on one line")
  expect(mapsAnswer(5, .failure(.throttled)) == #"{"error":"throttled","id":5,"ok":false}"#, "problem")

  expect(mapsProblem(MKError(.loadingThrottled)) == .throttled && mapsProblem(MKError(.placemarkNotFound)) == .notFound && mapsProblem(MKError(.serverFailure)) == .network, "MapKit errors")
  expect(mapsProblem(CLError(.network)) == .network && mapsProblem(CLError(.geocodeFoundNoResult)) == .notFound && mapsProblem(CLError(.geocodeCanceled)) == .cancelled, "geocoder errors")
  expect(mapsProblem(URLError(.notConnectedToInternet)) == .network && mapsProblem(nil) == .failed, "other errors")

  let world = MKMapSize.world.width
  let rect = mapRect(latitude: 0, longitude: 0, zoom: 2, width: 512, height: 256)
  expect(abs(rect.midX - world / 2) < 1 && abs(rect.midY - world / 2) < 1, "middle of the map")
  expect(abs(rect.width - world / 2) < 1 && abs(rect.height - world / 4) < 1, "size of the map")
  expect(abs(mapRect(latitude: 90, longitude: 0, zoom: 5, width: 100, height: 100).midY) < world / 500, "the pole is the edge")
  expect(nameParts(["Köln", nil, "", "Köln", "Deutschland"]) == ["Köln", "Deutschland"], "parts of a name")

  print("\(passed) passed, \(failed) failed")
  return failed == 0
}
