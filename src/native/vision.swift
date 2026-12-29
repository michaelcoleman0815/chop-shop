// Samples a video and reports where the faces are, as JSON on stdout.
//
// Vision runs on-device and needs no model download or network. Output is one
// record per sampled instant, with face rectangles in normalised coordinates
// whose origin is top-left, matching how the crop filter thinks.
//
// With --lift it cuts the subject out of one picture, as "lift subject" does in Photos (runLift below).
//
// With --stage it cuts the speaker out of every frame and stands them on a page (runStage below).
//
// With --masks it cuts things out instead (see runMasks below): the person, by
// person segmentation, or each object in the picture, by the foreground
// instance masks that "lift subject" uses. --masks-check says which this Mac
// can do. An older helper fails both, and the app then has no cut-outs.

import AVFoundation
import CoreImage
import Foundation
import ImageIO
import Vision

struct Face: Codable {
    let x: Double
    let y: Double
    let w: Double
    let h: Double
}

struct Sample: Codable {
    let t: Double
    let faces: [Face]
    /**
     * Everyone Vision sees, faced or not, upper bodies: a person seen from behind has a body here and no face
     * among the faces, which is how a shot over the congregation's shoulders is known.
     */
    let people: [Face]
}

func fail(_ message: String) -> Never {
    FileHandle.standardError.write(("chopshop-vision: " + message + "\n").data(using: .utf8)!)
    exit(1)
}

let args = CommandLine.arguments
if args.count >= 2 && (args[1] == "--masks" || args[1] == "--masks-check") {
    runMasks(Array(args.dropFirst()))
}
if args.count >= 2 && args[1] == "--track" {
    runTrack(Array(args.dropFirst()))
}
if args.count >= 2 && args[1] == "--screen" {
    runScreen(Array(args.dropFirst()))
}
if args.count >= 2 && args[1] == "--text" {
    runText(Array(args.dropFirst()))
}
if args.count >= 2 && args[1] == "--lift" {
    runLift(Array(args.dropFirst()))
}
if args.count >= 2 && args[1] == "--stage" {
    runStage(Array(args.dropFirst()))
}
if args.count >= 2 && args[1] == "--faces" {
    runFaces(Array(args.dropFirst()))
}
guard args.count >= 2 else { fail("usage: chopshop-vision <video> [startSec] [durationSec] [samplesPerSec]") }

let url = URL(fileURLWithPath: args[1])
let startSec = args.count > 2 ? Double(args[2]) ?? 0 : 0
let requestedDuration = args.count > 3 ? Double(args[3]) ?? 0 : 0
let samplesPerSec = args.count > 4 ? Double(args[4]) ?? 2 : 2

let asset = AVURLAsset(url: url)
let totalSeconds = CMTimeGetSeconds(asset.duration)
guard totalSeconds.isFinite, totalSeconds > 0 else { fail("could not read duration") }

let duration = requestedDuration > 0 ? min(requestedDuration, totalSeconds - startSec) : totalSeconds - startSec
guard duration > 0 else { fail("range is outside the video") }

let generator = AVAssetImageGenerator(asset: asset)
generator.appliesPreferredTrackTransform = true
// Exact frames are far slower than the nearest one, and a tenth of a second of
// slack makes no difference to where a face is.
generator.requestedTimeToleranceBefore = CMTime(seconds: 0.1, preferredTimescale: 600)
generator.requestedTimeToleranceAfter = CMTime(seconds: 0.1, preferredTimescale: 600)
// Faces are found just as well on a small image, and decoding is the cost here.
generator.maximumSize = CGSize(width: 640, height: 640)

let step = 1.0 / max(0.25, samplesPerSec)
var samples: [Sample] = []
var t = 0.0

while t < duration {
    let time = CMTime(seconds: startSec + t, preferredTimescale: 600)
    guard let cgImage = try? generator.copyCGImage(at: time, actualTime: nil) else {
        t += step
        continue
    }

    let request = VNDetectFaceRectanglesRequest()
    let humans = VNDetectHumanRectanglesRequest()
    let handler = VNImageRequestHandler(cgImage: cgImage, orientation: .up, options: [:])
    try? handler.perform([request, humans])

    // Vision's origin is bottom-left; flip so y grows downward.
    func flipped(_ box: CGRect) -> Face {
        return Face(x: Double(box.origin.x),
                    y: Double(1.0 - box.origin.y - box.height),
                    w: Double(box.width),
                    h: Double(box.height))
    }
    let faces: [Face] = (request.results ?? []).map { flipped($0.boundingBox) }
    let people: [Face] = (humans.results ?? []).map { flipped($0.boundingBox) }

    samples.append(Sample(t: t, faces: faces, people: people))
    t += step
}

let encoder = JSONEncoder()
guard let data = try? encoder.encode(samples), let json = String(data: data, encoding: .utf8) else {
    fail("could not encode results")
}
print(json)

// MARK: - Cut-outs
//
// chopshop-vision --masks-check
//     {"person": true, "objects": true}: what this Mac can cut out.
// chopshop-vision --masks <person|objects> <video> <outDir> <startSec> <durationSec> <samplesPerSec> <longSide>
//     One grey PNG per mask in outDir (white where the person or object is),
//     longSide pixels on its long side, and on stdout:
//     {"width": w, "height": h, "samples": [{"t": seconds into the video,
//      "masks": [{"id": n, "file": path, "box": [x, y, w, h]}]}]}
//     with boxes as fractions of the picture, origin top-left. Objects are
//     numbered as Vision found them in each picture; the app follows them.

struct MaskOut: Codable {
    let id: Int
    let file: String
    let box: [Double]
}

struct MaskSample: Codable {
    let t: Double
    let masks: [MaskOut]
}

struct MaskTrack: Codable {
    let width: Int
    let height: Int
    let samples: [MaskSample]
}

struct MaskAbility: Codable {
    let person: Bool
    let objects: Bool
}

func emit<T: Encodable>(_ value: T) -> Never {
    guard let data = try? JSONEncoder().encode(value), let json = String(data: data, encoding: .utf8) else {
        fail("could not encode results")
    }
    print(json)
    exit(0)
}

/// A mask as 8-bit grey, one byte per pixel, top row first.
struct Grey {
    let width: Int
    let height: Int
    var bytes: [UInt8]
}

/// A Vision mask (one 8-bit or 32-bit float component) as 8-bit grey at its own size.
func grey(from buffer: CVPixelBuffer) -> Grey? {
    CVPixelBufferLockBaseAddress(buffer, .readOnly)
    defer { CVPixelBufferUnlockBaseAddress(buffer, .readOnly) }
    let w = CVPixelBufferGetWidth(buffer)
    let h = CVPixelBufferGetHeight(buffer)
    let row = CVPixelBufferGetBytesPerRow(buffer)
    guard let base = CVPixelBufferGetBaseAddress(buffer), w > 0, h > 0 else { return nil }
    var out = [UInt8](repeating: 0, count: w * h)
    switch CVPixelBufferGetPixelFormatType(buffer) {
    case kCVPixelFormatType_OneComponent8:
        for y in 0..<h {
            let p = base.advanced(by: y * row).assumingMemoryBound(to: UInt8.self)
            for x in 0..<w { out[y * w + x] = p[x] }
        }
    case kCVPixelFormatType_OneComponent32Float:
        for y in 0..<h {
            let p = base.advanced(by: y * row).assumingMemoryBound(to: Float32.self)
            for x in 0..<w { out[y * w + x] = UInt8(max(0, min(255, (p[x] * 255).rounded()))) }
        }
    default:
        return nil
    }
    return Grey(width: w, height: h, bytes: out)
}

func cgImage(_ g: Grey) -> CGImage? {
    guard let provider = CGDataProvider(data: Data(g.bytes) as CFData) else { return nil }
    return CGImage(width: g.width, height: g.height, bitsPerComponent: 8, bitsPerPixel: 8, bytesPerRow: g.width,
                   space: CGColorSpaceCreateDeviceGray(),
                   bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.none.rawValue),
                   provider: provider, decode: nil, shouldInterpolate: true, intent: .defaultIntent)
}

/// A mask made smaller, so its long side is `long` pixels; never larger.
func scaled(_ g: Grey, long: Int) -> Grey {
    let k = Double(long) / Double(max(g.width, g.height))
    if k >= 1 { return g }
    let w = max(1, Int((Double(g.width) * k).rounded()))
    let h = max(1, Int((Double(g.height) * k).rounded()))
    guard let src = cgImage(g),
          let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0,
                              space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue)
    else { return g }
    ctx.interpolationQuality = .high
    ctx.draw(src, in: CGRect(x: 0, y: 0, width: w, height: h))
    guard let data = ctx.data else { return g }
    let row = ctx.bytesPerRow
    let p = data.assumingMemoryBound(to: UInt8.self)
    var out = [UInt8](repeating: 0, count: w * h)
    for y in 0..<h { for x in 0..<w { out[y * w + x] = p[y * row + x] } }
    return Grey(width: w, height: h, bytes: out)
}

/// Where a mask is more there than not, as fractions of it; nil when it is empty.
func box(_ g: Grey) -> [Double]? {
    var x0 = g.width, y0 = g.height, x1 = -1, y1 = -1
    for y in 0..<g.height {
        for x in 0..<g.width where g.bytes[y * g.width + x] > 127 {
            x0 = min(x0, x); x1 = max(x1, x); y0 = min(y0, y); y1 = max(y1, y)
        }
    }
    if x1 < 0 { return nil }
    let w = Double(g.width), h = Double(g.height)
    return [Double(x0) / w, Double(y0) / h, Double(x1 - x0 + 1) / w, Double(y1 - y0 + 1) / h]
}

func writePNG(_ g: Grey, to url: URL) -> Bool {
    guard let image = cgImage(g),
          let dest = CGImageDestinationCreateWithURL(url as CFURL, "public.png" as CFString, 1, nil)
    else { return false }
    CGImageDestinationAddImage(dest, image, nil)
    return CGImageDestinationFinalize(dest)
}

func runMasks(_ a: [String]) -> Never {
    if a[0] == "--masks-check" {
        var person = false
        var objects = false
        if #available(macOS 12.0, *) { person = true }
        if #available(macOS 14.0, *) { objects = true }
        emit(MaskAbility(person: person, objects: objects))
    }
    guard a.count >= 8 else {
        fail("usage: chopshop-vision --masks <person|objects> <video> <outDir> <startSec> <durationSec> <samplesPerSec> <longSide>")
    }
    let kind = a[1]
    guard kind == "person" || kind == "objects" else { fail("cut out person or objects, not \(kind)") }
    let url = URL(fileURLWithPath: a[2])
    let outDir = URL(fileURLWithPath: a[3], isDirectory: true)
    let start = Double(a[4]) ?? 0
    let wanted = Double(a[5]) ?? 0
    let rate = max(0.5, Double(a[6]) ?? 8)
    let long = max(32, Int(a[7]) ?? 512)
    try? FileManager.default.createDirectory(at: outDir, withIntermediateDirectories: true)

    let asset = AVURLAsset(url: url)
    let total = CMTimeGetSeconds(asset.duration)
    guard total.isFinite, total > 0 else { fail("could not read duration") }
    let duration = wanted > 0 ? min(wanted, total - start) : total - start
    guard duration > 0 else { fail("range is outside the video") }

    let generator = AVAssetImageGenerator(asset: asset)
    generator.appliesPreferredTrackTransform = true
    // A mask has to line up with the frame it is of, so the frame read is the one asked for.
    generator.requestedTimeToleranceBefore = CMTime(value: 1, timescale: 120)
    generator.requestedTimeToleranceAfter = CMTime(value: 1, timescale: 120)
    // Vision cuts out as well from a picture this size, and decoding is most of the cost.
    generator.maximumSize = CGSize(width: 1280, height: 1280)

    var samples: [MaskSample] = []
    var width = 0
    var height = 0
    var n = 0
    while Double(n) / rate <= duration + 1e-6 {
        let at = start + Double(n) / rate
        // Named by the moment, so a later stretch of the same recording never writes over an earlier one's masks.
        let ms = Int((at * 1000).rounded())
        n += 1
        guard let image = try? generator.copyCGImage(at: CMTime(seconds: at, preferredTimescale: 600), actualTime: nil) else {
            continue
        }
        let handler = VNImageRequestHandler(cgImage: image, orientation: .up, options: [:])
        var outs: [MaskOut] = []
        func keep(_ buffer: CVPixelBuffer, id: Int, name: String) {
            guard let g = grey(from: buffer) else { return }
            let s = scaled(g, long: long)
            width = s.width
            height = s.height
            let file = outDir.appendingPathComponent(name)
            if let b = box(s), writePNG(s, to: file) { outs.append(MaskOut(id: id, file: file.path, box: b)) }
        }
        if kind == "person" {
            guard #available(macOS 12.0, *) else { fail("cutting out a person needs macOS 12") }
            let request = VNGeneratePersonSegmentationRequest()
            request.qualityLevel = .balanced
            request.outputPixelFormat = kCVPixelFormatType_OneComponent8
            try? handler.perform([request])
            if let buffer = request.results?.first?.pixelBuffer {
                keep(buffer, id: 1, name: String(format: "person-%08d.png", ms))
            }
        } else {
            guard #available(macOS 14.0, *) else { fail("cutting out objects needs macOS 14") }
            let request = VNGenerateForegroundInstanceMaskRequest()
            try? handler.perform([request])
            if let observation = request.results?.first {
                for instance in observation.allInstances {
                    guard let buffer = try? observation.generateScaledMaskForImage(
                        forInstances: IndexSet(integer: instance), from: handler)
                    else { continue }
                    keep(buffer, id: instance, name: String(format: "object-%08d-%d.png", ms, instance))
                }
            }
        }
        samples.append(MaskSample(t: at, masks: outs))
    }
    emit(MaskTrack(width: width, height: height, samples: samples))
}

// MARK: - Following an object
//
// --track follows one object through a stretch of a video, for a graphic to
// stay on it: a phone held up, a product turned in the hand. Given no box, it
// picks the object itself on the first frame: of what objectness saliency
// says stands out, not a face and not most of the picture, the one nearest a
// hand when a hand is in shot, else the biggest. Then Vision's object tracker
// follows it frame by frame, and each frame its box is measured again, so
// its size follows the object as it nears or goes (below). Boxes are
// fractions of the picture, top-left origin; a frame where it is lost has
// none.

struct TrackSample: Codable {
    let t: Double
    let box: [Double]?
    let c: Double
    /** Its size against the box it started in: 2 is twice as wide and tall. Absent where it was lost. */
    let s: Double?
}

struct TrackResult: Codable {
    /** How the object was chosen: given, hand (nearest a hand) or salient (the biggest that stands out). */
    let found: String
    let start: [Double]
    let width: Int
    let height: Int
    /** The boxes' sizes are measured, frame by frame; a helper from before kept the first box's size throughout. */
    let sized: Bool
    let samples: [TrackSample]
}

// MARK: - Measuring its size
//
// Vision's tracker follows where an object goes but keeps the box it was
// given: an object brought nearer the camera outgrows it and the tracker loses
// it. So each frame the box is measured again by matching the object's own
// picture (a small grey patch taken on the first frame, and slowly updated
// while the match is good) over a few sizes and places around where the
// tracker and the frame before put it. The best match is the box, and its
// size against the first box is the scale.

/** A frame in grey, 0 to 1, top row first. */
struct Luma {
    let w: Int
    let h: Int
    let px: [Float]
}

func lumaOf(_ image: CGImage) -> Luma? {
    let w = image.width
    let h = image.height
    guard w > 0, h > 0 else { return nil }
    var bytes = [UInt8](repeating: 0, count: w * h)
    let drawn = bytes.withUnsafeMutableBytes { buf -> Bool in
        guard let ctx = CGContext(
            data: buf.baseAddress, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w,
            space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue)
        else { return false }
        ctx.interpolationQuality = .low
        ctx.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
        return true
    }
    guard drawn else { return nil }
    return Luma(w: w, h: h, px: bytes.map { (b: UInt8) -> Float in Float(b) / 255 })
}

/** The measuring's constants. Statics, since top-level lets are not set yet when --track runs (it runs before them). */
enum Measure {
    /** Samples across a patch, each way. */
    static let patch = 24
    /** Below this the patch is not the object any more. */
    static let same: Float = 0.55
}

func sampleGrey(_ g: Luma, _ x: Double, _ y: Double) -> Float {
    let fx = min(max(x, 0), Double(g.w - 1))
    let fy = min(max(y, 0), Double(g.h - 1))
    let x0 = Int(fx)
    let y0 = Int(fy)
    let x1 = min(x0 + 1, g.w - 1)
    let y1 = min(y0 + 1, g.h - 1)
    let ax = Float(fx - Double(x0))
    let ay = Float(fy - Double(y0))
    let a: Float = g.px[y0 * g.w + x0]
    let b: Float = g.px[y0 * g.w + x1]
    let c: Float = g.px[y1 * g.w + x0]
    let d: Float = g.px[y1 * g.w + x1]
    let top: Float = a + (b - a) * ax
    let bottom: Float = c + (d - c) * ax
    return top + (bottom - top) * ay
}

/** The picture inside a box (fractions, top-left origin) as a patch with its mean taken off and its length 1; nil when flat or tiny. */
func patchOf(_ g: Luma, _ box: [Double]) -> [Float]? {
    let bx = box[0] * Double(g.w)
    let by = box[1] * Double(g.h)
    let bw = box[2] * Double(g.w)
    let bh = box[3] * Double(g.h)
    if bw < 6 || bh < 6 { return nil }
    var out = [Float](repeating: 0, count: Measure.patch * Measure.patch)
    var sum: Float = 0
    let n = Double(Measure.patch)
    for j in 0..<Measure.patch {
        let y: Double = by + (Double(j) + 0.5) / n * bh - 0.5
        for i in 0..<Measure.patch {
            let x: Double = bx + (Double(i) + 0.5) / n * bw - 0.5
            let v = sampleGrey(g, x, y)
            out[j * Measure.patch + i] = v
            sum += v
        }
    }
    return unit(out, mean: sum / Float(out.count))
}

func unit(_ v: [Float], mean: Float) -> [Float]? {
    var c = v
    var norm: Float = 0
    for i in 0..<c.count {
        c[i] -= mean
        norm += c[i] * c[i]
    }
    norm = norm.squareRoot()
    if norm < 1e-3 { return nil }
    for i in 0..<c.count { c[i] /= norm }
    return c
}

/** How alike two patches are: 1 the same, 0 unrelated. */
func likeness(_ a: [Float], _ b: [Float]) -> Float {
    var d: Float = 0
    for i in 0..<a.count { d += a[i] * b[i] }
    return d
}

/**
 * The box that best matches the object's patch near each of `seeds`: the
 * same shape, a little bigger or smaller, a little to any side, searched
 * coarsely and then finely around the best. Its likeness comes with it.
 */
func measure(_ g: Luma, _ template: [Float], seeds: [[Double]]) -> ([Double], Float)? {
    var best: ([Double], Float)? = nil
    func trial(_ box: [Double]) {
        guard box[2] > 0.004, box[3] > 0.004, box[2] < 1.5, box[3] < 1.5, let p = patchOf(g, box) else { return }
        let score = likeness(template, p)
        if best == nil || score > best!.1 { best = (box, score) }
    }
    for (pass, step) in [0.06, 0.02].enumerated() {
        let around: [[Double]] = pass == 0 ? seeds : (best.map { [$0.0] } ?? [])
        for seed in around {
            let cx = seed[0] + seed[2] / 2
            let cy = seed[1] + seed[3] / 2
            for si in -3...3 {
                let k = 1 + Double(si) * step
                let w = seed[2] * k
                let h = seed[3] * k
                for dy in -3...3 {
                    for dx in -3...3 {
                        let x: Double = cx + Double(dx) * step * seed[2] - w / 2
                        let y: Double = cy + Double(dy) * step * seed[3] - h / 2
                        trial([x, y, w, h])
                    }
                }
            }
        }
    }
    return best
}


/** A box with its origin flipped from Vision's bottom-left to the top-left. */
func topLeft(_ r: CGRect) -> [Double] {
    return [Double(r.origin.x), Double(1 - r.origin.y - r.height), Double(r.width), Double(r.height)]
}

func area(_ r: CGRect) -> CGFloat { return max(0, r.width) * max(0, r.height) }

/** The object to follow on this frame, in Vision's coordinates, and how it was chosen. */
func findObject(_ image: CGImage) -> (CGRect, String)? {
    let saliency = VNGenerateObjectnessBasedSaliencyImageRequest()
    let faces = VNDetectFaceRectanglesRequest()
    let hands = VNDetectHumanHandPoseRequest()
    hands.maximumHandCount = 2
    let handler = VNImageRequestHandler(cgImage: image, orientation: .up, options: [:])
    try? handler.perform([saliency, faces, hands])
    let objects = (saliency.results?.first)?.salientObjects?.map { $0.boundingBox } ?? []
    let faceBoxes = faces.results?.map { $0.boundingBox } ?? []
    // Not a face, not the whole person or most of the picture, and big enough to put something on.
    let candidates = objects.filter { box in
        let a = area(box)
        if a > 0.6 || a < 0.004 { return false }
        return !faceBoxes.contains { f in area(box.intersection(f)) > 0.4 * a }
    }
    guard !candidates.isEmpty else { return nil }
    // Where the hands are: the middle of each hand's points Vision is sure of.
    var handPoints: [CGPoint] = []
    for observation in hands.results ?? [] {
        guard let points = try? observation.recognizedPoints(.all) else { continue }
        let sure = points.values.filter { $0.confidence > 0.3 }
        guard !sure.isEmpty else { continue }
        let x = sure.map { $0.location.x }.reduce(0, +) / CGFloat(sure.count)
        let y = sure.map { $0.location.y }.reduce(0, +) / CGFloat(sure.count)
        handPoints.append(CGPoint(x: x, y: y))
    }
    if !handPoints.isEmpty {
        let near = candidates.min { a, b in
            let da = handPoints.map { hypot($0.x - a.midX, $0.y - a.midY) }.min() ?? 9
            let db = handPoints.map { hypot($0.x - b.midX, $0.y - b.midY) }.min() ?? 9
            return da < db
        }
        if let near = near { return (near, "hand") }
    }
    let biggest = candidates.max { area($0) < area($1) }!
    return (biggest, "salient")
}

func runTrack(_ a: [String]) -> Never {
    guard a.count >= 5 else {
        fail("usage: chopshop-vision --track <video> <startSec> <durationSec> <samplesPerSec> [x y w h]")
    }
    let url = URL(fileURLWithPath: a[1])
    let start = Double(a[2]) ?? 0
    let wanted = Double(a[3]) ?? 0
    let rate = max(1, min(30, Double(a[4]) ?? 15))
    let given: [Double]? = a.count >= 9 ? [a[5], a[6], a[7], a[8]].compactMap { Double($0) } : nil

    let asset = AVURLAsset(url: url)
    let total = CMTimeGetSeconds(asset.duration)
    guard total.isFinite, total > 0 else { fail("could not read duration") }
    let duration = wanted > 0 ? min(wanted, total - start) : total - start
    guard duration > 0 else { fail("range is outside the video") }

    let generator = AVAssetImageGenerator(asset: asset)
    generator.appliesPreferredTrackTransform = true
    // Each frame read as asked: the tracker compares one with the next.
    let slack = CMTime(seconds: 0.5 / rate, preferredTimescale: 600)
    generator.requestedTimeToleranceBefore = slack
    generator.requestedTimeToleranceAfter = slack
    generator.maximumSize = CGSize(width: 960, height: 960)

    var samples: [TrackSample] = []
    var observation: VNDetectedObjectObservation? = nil
    var startBox: [Double] = []
    var found = "given"
    var width = 0
    var height = 0
    let sequence = VNSequenceRequestHandler()
    // The object's own picture, and where it was last measured.
    var template: [Float]? = nil
    var lastBox: [Double]? = nil
    var n = 0
    /** Its size against the box it started in. */
    func scaleOf(_ box: [Double]) -> Double {
        return startBox.count == 4 && startBox[2] > 0 ? box[2] / startBox[2] : 1
    }
    while Double(n) / rate <= duration + 1e-6 {
        let t = Double(n) / rate
        n += 1
        guard let image = try? generator.copyCGImage(at: CMTime(seconds: start + t, preferredTimescale: 600), actualTime: nil)
        else {
            // A frame that will not decode is a moment the object is not seen, so every sample keeps its time.
            if observation != nil { samples.append(TrackSample(t: t, box: nil, c: 0, s: nil)) }
            continue
        }
        width = image.width
        height = image.height
        let frame = lumaOf(image)
        guard let last = observation else {
            // The first frame: the box given, or the object found on it.
            if let g = given, g.count == 4 {
                let r = CGRect(x: g[0], y: 1 - g[1] - g[3], width: g[2], height: g[3])
                observation = VNDetectedObjectObservation(boundingBox: r)
                startBox = g
            } else if let (r, how) = findObject(image) {
                observation = VNDetectedObjectObservation(boundingBox: r)
                startBox = topLeft(r)
                found = how
            } else {
                fail("there is nothing in the picture to follow")
            }
            if let f = frame { template = patchOf(f, startBox) }
            lastBox = startBox
            samples.append(TrackSample(t: t, box: startBox, c: 1, s: 1))
            continue
        }
        let request = VNTrackObjectRequest(detectedObjectObservation: last)
        request.trackingLevel = .accurate
        try? sequence.perform([request], on: image)
        let next = request.results?.first as? VNDetectedObjectObservation
        if let next = next { observation = next }
        // Below this the tracker is guessing: the frame says it lost the object.
        let trackerSure = next.map { Double($0.confidence) >= 0.3 } ?? false
        let tracked = next.map { topLeft($0.boundingBox) }
        // Measured again around where the tracker puts it and where it was, at the size it last had.
        var seeds: [[Double]] = []
        if let tb = tracked, let lb = lastBox {
            let x: Double = tb[0] + tb[2] / 2 - lb[2] / 2
            let y: Double = tb[1] + tb[3] / 2 - lb[3] / 2
            seeds.append([x, y, lb[2], lb[3]])
        }
        if let lb = lastBox { seeds.append(lb) }
        if let f = frame, let tpl = template, let (box, score) = measure(f, tpl, seeds: seeds), score >= Measure.same {
            lastBox = box
            // The object's picture drifts with the light and its turning: a good match teaches it a little.
            if score > 0.75, let p = patchOf(f, box), let blended = unit(zip(tpl, p).map { (a: Float, b: Float) -> Float in a * 0.85 + b * 0.15 }, mean: 0) {
                template = blended
            }
            if !trackerSure {
                // The tracker lost it where the match did not: it starts again from the match.
                observation = VNDetectedObjectObservation(boundingBox: CGRect(x: box[0], y: 1 - box[1] - box[3], width: box[2], height: box[3]))
            }
            let sure: Double = next.map { Double($0.confidence) } ?? 0
            samples.append(TrackSample(t: t, box: box, c: max(Double(score), sure), s: scaleOf(box)))
            continue
        }
        // No match: the tracker's word for where it is, at the size it last had, when the tracker is sure.
        if trackerSure, let tb = tracked {
            let lb = lastBox ?? tb
            let x: Double = tb[0] + tb[2] / 2 - lb[2] / 2
            let y: Double = tb[1] + tb[3] / 2 - lb[3] / 2
            let box: [Double] = [x, y, lb[2], lb[3]]
            lastBox = box
            samples.append(TrackSample(t: t, box: box, c: Double(next!.confidence), s: scaleOf(box)))
        } else {
            samples.append(TrackSample(t: t, box: nil, c: next.map { Double($0.confidence) } ?? 0, s: nil))
        }
    }
    emit(TrackResult(found: found, start: startBox, width: width, height: height, sized: true, samples: samples))
}


// MARK: - What is on screen
//
// chopshop-vision --screen <video> <startSec> <durationSec> <samplesPerSec>
//     [{"t":0,"lines":[{"text":"...","x":0.02,"y":0.1,"w":0.5,"h":0.03}],"faces":[...],"windows":[...]}]
// The lines of text Vision reads in the picture, each with where it sits (top-left origin, shares of the frame),
// the faces, and the windows a face sits in: a screen recording with the speaker kept in a box in a corner, so
// an edit knows what the picture shows, where its words are, and where the speaker is.

struct ScreenLine: Codable {
    let text: String
    let x: Double
    let y: Double
    let w: Double
    let h: Double
}

struct ScreenSample: Codable {
    let t: Double
    let lines: [ScreenLine]
    let faces: [Face]
    let windows: [Face]
}

func runScreen(_ a: [String]) -> Never {
    guard a.count >= 2 else { fail("usage: chopshop-vision --screen <video> [startSec] [durationSec] [samplesPerSec]") }
    let url = URL(fileURLWithPath: a[1])
    let start = a.count > 2 ? Double(a[2]) ?? 0 : 0
    let wanted = a.count > 3 ? Double(a[3]) ?? 0 : 0
    let rate = a.count > 4 ? max(0.05, min(4, Double(a[4]) ?? 0.5)) : 0.5
    let asset = AVURLAsset(url: url)
    let total = CMTimeGetSeconds(asset.duration)
    guard total.isFinite, total > 0 else { fail("could not read duration") }
    let duration = wanted > 0 ? min(wanted, total - start) : total - start
    guard duration > 0 else { fail("range is outside the video") }

    let generator = AVAssetImageGenerator(asset: asset)
    generator.appliesPreferredTrackTransform = true
    generator.requestedTimeToleranceBefore = CMTime(seconds: 0.1, preferredTimescale: 600)
    generator.requestedTimeToleranceAfter = CMTime(seconds: 0.1, preferredTimescale: 600)
    // Words on a screen recording read at this size; smaller loses the small print.
    generator.maximumSize = CGSize(width: 1920, height: 1920)

    func flipped(_ box: CGRect) -> Face {
        return Face(x: Double(box.origin.x), y: Double(1.0 - box.origin.y - box.height), w: Double(box.width), h: Double(box.height))
    }
    var samples: [ScreenSample] = []
    var n = 0
    while Double(n) / rate < duration {
        let t = Double(n) / rate
        n += 1
        guard let image = try? generator.copyCGImage(at: CMTime(seconds: start + t, preferredTimescale: 600), actualTime: nil) else { continue }
        let text = VNRecognizeTextRequest()
        // Fast reads a page of text in a few tens of milliseconds: enough to know what it says and where.
        text.recognitionLevel = .fast
        text.usesLanguageCorrection = false
        let faces = VNDetectFaceRectanglesRequest()
        let boxes = VNDetectRectanglesRequest()
        boxes.minimumSize = 0.08
        boxes.maximumObservations = 8
        boxes.minimumConfidence = 0.5
        boxes.minimumAspectRatio = 0.3
        boxes.maximumAspectRatio = 1.0
        boxes.quadratureTolerance = 12
        let handler = VNImageRequestHandler(cgImage: image, orientation: .up, options: [:])
        try? handler.perform([text, faces, boxes])
        let lines: [ScreenLine] = (text.results ?? []).compactMap { obs in
            guard let read = obs.topCandidates(1).first?.string, !read.trimmingCharacters(in: .whitespaces).isEmpty else { return nil }
            let f = flipped(obs.boundingBox)
            return ScreenLine(text: String(read.prefix(160)), x: f.x, y: f.y, w: f.w, h: f.h)
        }
        let found = (faces.results ?? []).map { flipped($0.boundingBox) }
        // A window is a box smaller than the frame with a face inside it.
        let windows: [Face] = (boxes.results ?? []).map { flipped($0.boundingBox) }.filter { box in
            box.w * box.h < 0.5 && found.contains { f in
                let cx = f.x + f.w / 2
                let cy = f.y + f.h / 2
                return cx > box.x && cx < box.x + box.w && cy > box.y && cy < box.y + box.h
            }
        }
        samples.append(ScreenSample(t: t, lines: lines, faces: found, windows: windows))
    }
    let encoder = JSONEncoder()
    guard let data = try? encoder.encode(samples), let json = String(data: data, encoding: .utf8) else { fail("could not encode results") }
    print(json)
    exit(0)
}

// chopshop-vision --text <image>
//
// The words on a still picture of a page (an article, a post), read accurately, with where each line and each word
// sits, as shares of the picture from its top left: an article graphic sweeps its marker along the very words the
// speaker reads (shared/motion/templates/article).

struct TextWord: Codable {
    let text: String
    let x: Double
    let y: Double
    let w: Double
    let h: Double
}

struct TextLine: Codable {
    let text: String
    let x: Double
    let y: Double
    let w: Double
    let h: Double
    let words: [TextWord]
}

struct PageText: Codable {
    let width: Int
    let height: Int
    let lines: [TextLine]
    /// Which reader read it: "accurate", "fast" (the accurate one did not finish), or "fast only" (asked for).
    let reader: String
}

func runText(_ a: [String]) -> Never {
    guard a.count >= 2 else { fail("usage: chopshop-vision --text <image> [--fast]") }
    let fastOnly = a.count >= 3 && a[2] == "--fast"
    let url = URL(fileURLWithPath: a[1])
    guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
          let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else { fail("could not read the picture") }
    func flipped(_ box: CGRect) -> (Double, Double, Double, Double) {
        return (Double(box.origin.x), Double(1.0 - box.origin.y - box.height), Double(box.width), Double(box.height))
    }
    // The fast reader first, then the accurate one where this Mac can run it. On some Macs the accurate reader's
    // Neural Engine model fails to load, and only says so after nearly a minute, holding up any other reading behind
    // it (seen 2 December 2026: every picture, however small, 56 s), so it has eight seconds to do better than the fast.
    var request = VNRecognizeTextRequest()
    request.recognitionLevel = .fast
    request.usesLanguageCorrection = false
    do {
        try VNImageRequestHandler(cgImage: image, orientation: .up, options: [:]).perform([request])
    } catch { fail("could not read the words: \(error.localizedDescription)") }
    var reader = fastOnly ? "fast only" : "fast"
    if !fastOnly {
        let accurate = VNRecognizeTextRequest()
        accurate.recognitionLevel = .accurate
        accurate.usesLanguageCorrection = true
        var read = false
        let done = DispatchSemaphore(value: 0)
        DispatchQueue.global(qos: .userInitiated).async {
            read = (try? VNImageRequestHandler(cgImage: image, orientation: .up, options: [:]).perform([accurate])) != nil
            done.signal()
        }
        if done.wait(timeout: .now() + 8) == .success && read && !(accurate.results ?? []).isEmpty {
            request = accurate
            reader = "accurate"
        }
    }
    var lines: [TextLine] = []
    for obs in request.results ?? [] {
        guard let candidate = obs.topCandidates(1).first else { continue }
        let read = candidate.string
        if read.trimmingCharacters(in: .whitespaces).isEmpty { continue }
        var words: [TextWord] = []
        // Each word's own box, from the line's reading of it.
        read.enumerateSubstrings(in: read.startIndex..<read.endIndex, options: .byWords) { word, range, _, _ in
            guard let word = word, let box = try? candidate.boundingBox(for: range)?.boundingBox else { return }
            let (x, y, w, h) = flipped(box)
            words.append(TextWord(text: word, x: x, y: y, w: w, h: h))
        }
        let (x, y, w, h) = flipped(obs.boundingBox)
        lines.append(TextLine(text: String(read.prefix(400)), x: x, y: y, w: w, h: h, words: words))
    }
    // Top to bottom, then left to right, as a page is read.
    lines.sort { abs($0.y - $1.y) > min($0.h, $1.h) * 0.5 ? $0.y < $1.y : $0.x < $1.x }
    let page = PageText(width: image.width, height: image.height, lines: lines, reader: reader)
    guard let data = try? JSONEncoder().encode(page), let json = String(data: data, encoding: .utf8) else { fail("could not encode results") }
    print(json)
    exit(0)
}

// MARK: - Lifting a picture's subject
//
// --lift <image> <out.png> cuts the subject out of a picture, as "lift subject" does in Photos, so a product
// photo becomes a cut-out with no background, for a pop on the chest. A picture already transparent round its
// edges (a product page's own cut-out) is only trimmed to what it shows. Prints the cut-out's size, where it sat
// in the picture (fractions, top-left origin), and how much of the picture it kept; fails when nothing stands out.

struct Lifted: Codable {
    let width: Int
    let height: Int
    let x: Double
    let y: Double
    let w: Double
    let h: Double
    /** The share of the picture's pixels the cut-out keeps. */
    let kept: Double
    /** Lifted from its background, or only trimmed. */
    let lifted: Bool
}

/** A picture's pixels as RGBA, 8 bits each, premultiplied. */
func rgbaPixels(_ image: CGImage) -> [UInt8]? {
    let w = image.width
    let h = image.height
    var data = [UInt8](repeating: 0, count: w * h * 4)
    let ok = data.withUnsafeMutableBytes { buf -> Bool in
        guard let ctx = CGContext(data: buf.baseAddress, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
                                  space: CGColorSpaceCreateDeviceRGB(),
                                  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return false }
        ctx.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
        return true
    }
    return ok ? data : nil
}

/** Where a picture's alpha shows anything, in pixels, and how many pixels it shows; nil when it shows none. */
func alphaBox(_ px: [UInt8], _ w: Int, _ h: Int) -> (CGRect, Int)? {
    var x0 = w, y0 = h, x1 = -1, y1 = -1, n = 0
    for y in 0..<h {
        for x in 0..<w where px[(y * w + x) * 4 + 3] > 12 {
            n += 1
            if x < x0 { x0 = x }
            if x > x1 { x1 = x }
            if y < y0 { y0 = y }
            if y > y1 { y1 = y }
        }
    }
    return x1 < 0 ? nil : (CGRect(x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1), n)
}

func writePNG(_ image: CGImage, to url: URL) -> Bool {
    guard let dest = CGImageDestinationCreateWithURL(url as CFURL, "public.png" as CFString, 1, nil) else { return false }
    CGImageDestinationAddImage(dest, image, nil)
    return CGImageDestinationFinalize(dest)
}

func runLift(_ a: [String]) -> Never {
    guard a.count >= 3 else { fail("usage: chopshop-vision --lift <image> <out.png>") }
    let url = URL(fileURLWithPath: a[1])
    let out = URL(fileURLWithPath: a[2])
    guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
          let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else { fail("could not read the picture") }
    let W = image.width
    let H = image.height
    func finish(_ cut: CGImage, _ box: CGRect, _ n: Int, lifted: Bool) -> Never {
        guard let trimmed = cut.cropping(to: box), writePNG(trimmed, to: out) else { fail("could not write the cut-out") }
        emit(Lifted(width: trimmed.width, height: trimmed.height, x: Double(box.minX) / Double(W), y: Double(box.minY) / Double(H),
                    w: Double(box.width) / Double(W), h: Double(box.height) / Double(H),
                    kept: Double(n) / Double(W * H), lifted: lifted))
    }
    // Already a cut-out (a product page's own, or one lifted before): a good share of it is clear. Trimmed, not
    // lifted again, which would cut into it.
    let alpha = image.alphaInfo
    if alpha != .none && alpha != .noneSkipFirst && alpha != .noneSkipLast, let px = rgbaPixels(image) {
        var clear = 0
        for i in stride(from: 3, to: px.count, by: 4) where px[i] < 13 { clear += 1 }
        if Double(clear) / Double(W * H) > 0.03, let (box, n) = alphaBox(px, W, H) {
            finish(image, box, n, lifted: false)
        }
    }
    guard #available(macOS 14.0, *) else { fail("lifting a subject needs macOS 14") }
    let handler = VNImageRequestHandler(cgImage: image, orientation: .up, options: [:])
    let request = VNGenerateForegroundInstanceMaskRequest()
    do { try handler.perform([request]) } catch { fail("could not lift: \(error.localizedDescription)") }
    guard let observation = request.results?.first, !observation.allInstances.isEmpty else { fail("nothing stands out to lift") }
    guard let buffer = try? observation.generateMaskedImage(ofInstances: observation.allInstances, from: handler,
                                                             croppedToInstancesExtent: false) else { fail("could not lift") }
    let ci = CIImage(cvPixelBuffer: buffer)
    guard let masked = CIContext().createCGImage(ci, from: ci.extent),
          let px = rgbaPixels(masked), let (box, n) = alphaBox(px, masked.width, masked.height) else { fail("could not lift") }
    finish(masked, box, n, lifted: true)
}

// MARK: The speaker on a page

/// Where the recording sits on the page from a moment on: its top left corner, and page pixels to one of its own.
struct StagePlace: Decodable {
    let t: Double
    let x: Double
    let y: Double
    let k: Double
    /// Comes on with a cut rather than being moved to.
    let cut: Bool?
}

/// Where the speaker's face is in the recording, in its pixels.
struct StageFace: Decodable {
    let t: Double
    let x: Double
    let y: Double
    let h: Double
}

struct StageRun: Decodable {
    let from: Double
    let to: Double
}

struct StageShadow: Decodable {
    let x: Double
    let y: Double
    let blur: Double
    let alpha: Double
}

/// A page and the speaker on it (shared/stage). Seconds are the recording's; the files start at `offset`.
struct StageSpec: Decodable {
    let video: String
    /// The page with the speaker on it, and where they are on it: white on black, frame for frame the same.
    let out: String
    let matte: String
    let width: Int
    let height: Int
    let fps: Double
    let offset: Double
    let duration: Double
    /// The stretches that play. Between them the last frame holds, which nobody sees.
    let runs: [StageRun]
    let place: [StagePlace]
    let faces: [StageFace]
    /// What they stand on: a picture the page's size.
    let backdrop: String
    /// The room they were filmed in, kept behind them in a window of the page (x, y, w, h) through its own colours.
    let room: [Double]?
    let roomCube: String?
    let roomBlur: Double?
    let roomAbove: Double?
    /// Laid over the room, under them; and over everything.
    let shade: String?
    let over: String?
    /// Where they may show: a picture the page's size, its brightness how much.
    let clip: String?
    /// Their colours, and the colours of their edges, where the wall behind them shines through.
    let cube: String
    let edgeCube: String
    /// The recording is left whole behind them, for a page that is drawn over it but for them: nothing of one page's colour
    /// is then left at their edges when it turns to another.
    let whole: Bool?
    /// How cold each colour is, red for the blues of a stage's screens and green for a violet wall: what shows through the
    /// gaps in them.
    let coldCube: String
    /// Rows of the recording under this never show: the heads in front of a stage.
    let floor: Double
    let shadow: StageShadow?
    let sharpen: Double?
}

@available(macOS 14.0, *)
final class Stage {
    let spec: StageSpec
    let ctx = CIContext(options: [.workingColorSpace: NSNull(), .outputColorSpace: NSNull(), .cacheIntermediates: false])
    let page: CGRect
    let backdrop: CIImage
    let shade: CIImage?
    let over: CIImage?
    let clip: CIImage?
    let cube: (Data, Int)
    let edgeCube: (Data, Int)
    let coldCube: (Data, Int)
    let roomCube: (Data, Int)?
    /// Kept from frame to frame, so an edge settles instead of shimmering.
    let person: VNGeneratePersonSegmentationRequest
    let sequence = VNSequenceRequestHandler()

    init(_ s: StageSpec) {
        spec = s
        page = CGRect(x: 0, y: 0, width: s.width, height: s.height)
        func picture(_ path: String?) -> CIImage? {
            guard let path else { return nil }
            guard let image = CIImage(contentsOf: URL(fileURLWithPath: path), options: [.colorSpace: NSNull()]) else { fail("could not read \(path)") }
            return image
        }
        func table(_ path: String) -> (Data, Int) {
            guard let data = FileManager.default.contents(atPath: path) else { fail("could not read \(path)") }
            let side = Int(pow(Double(data.count / 16), 1.0 / 3.0).rounded())
            guard side * side * side * 16 == data.count else { fail("a colour table of the wrong size") }
            return (data, side)
        }
        guard let back = picture(s.backdrop) else { fail("no page") }
        backdrop = back
        shade = picture(s.shade)
        over = picture(s.over)
        clip = picture(s.clip)
        cube = table(s.cube)
        edgeCube = table(s.edgeCube)
        coldCube = table(s.coldCube)
        roomCube = s.roomCube.map(table)
        person = VNGeneratePersonSegmentationRequest()
        person.qualityLevel = .accurate
        person.outputPixelFormat = kCVPixelFormatType_OneComponent8
    }

    func coloured(_ image: CIImage, _ table: (Data, Int)) -> CIImage {
        image.applyingFilter("CIColorCube", parameters: ["inputCubeDimension": table.1, "inputCubeData": table.0])
    }

    /// A grey mask fitted to the recording's frame.
    func fitted(_ buffer: CVPixelBuffer, _ size: CGRect) -> CIImage {
        let m = CIImage(cvPixelBuffer: buffer, options: [.colorSpace: NSNull()])
        return m.transformed(by: CGAffineTransform(scaleX: size.width / m.extent.width, y: size.height / m.extent.height)).cropped(to: size)
    }

    func faceAt(_ t: Double) -> StageFace? {
        guard let first = spec.faces.first else { return nil }
        guard let i = spec.faces.firstIndex(where: { $0.t >= t }) else { return spec.faces.last }
        if i == 0 { return first }
        let a = spec.faces[i - 1], b = spec.faces[i]
        let f = (t - a.t) / max(1e-6, b.t - a.t)
        return StageFace(t: t, x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, h: a.h + (b.h - a.h) * f)
    }

    /// White from the top of the frame down to their chin.
    func aboveChin(_ size: CGRect, at t: Double) -> CIImage {
        guard let face = faceAt(t) else { return CIImage(color: CIColor(red: 1, green: 1, blue: 1)).cropped(to: size) }
        let chin = size.height - face.y - face.h * 0.5
        return CIFilter(name: "CILinearGradient", parameters: [
            "inputPoint0": CIVector(x: 0, y: chin), "inputPoint1": CIVector(x: 0, y: chin + face.h * 0.2),
            "inputColor0": CIColor(red: 0, green: 0, blue: 0), "inputColor1": CIColor(red: 1, green: 1, blue: 1)
        ])!.outputImage!.cropped(to: size)
    }

    /// The room round the one body the speaker's face is on, white: the people found, looked at small, followed out from
    /// their head as far as it joins up.
    func only(_ found: CVPixelBuffer, _ size: CGRect, at t: Double) -> CIImage {
        let all = CIImage(color: CIColor(red: 1, green: 1, blue: 1)).cropped(to: size)
        guard let face = faceAt(t) else { return all }
        CVPixelBufferLockBaseAddress(found, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(found, .readOnly) }
        guard let base = CVPixelBufferGetBaseAddress(found)?.assumingMemoryBound(to: UInt8.self) else { return all }
        let W = CVPixelBufferGetWidth(found), H = CVPixelBufferGetHeight(found), row = CVPixelBufferGetBytesPerRow(found)
        let w = 320, h = 180
        var on = [Bool](repeating: false, count: w * h)
        for y in 0..<h {
            let line = base + (y * H / h + H / h / 2) * row
            for x in 0..<w { on[y * w + x] = line[x * W / w + W / w / 2] > 90 }
        }
        // From the face, or the nearest of them to it when it has turned away.
        let fx = Int(face.x / size.width * Double(w)), fy = Int(face.y / size.height * Double(h))
        let near = Int(face.h / size.height * Double(h))
        var start = -1, best = Int.max
        for y in max(0, fy - near)..<min(h, max(1, fy + near * 2)) {
            for x in max(0, fx - near * 2)..<min(w, max(1, fx + near * 2)) where on[y * w + x] {
                let d = (x - fx) * (x - fx) + (y - fy) * (y - fy)
                if d < best { best = d; start = y * w + x }
            }
        }
        guard start >= 0 else { return all }
        var theirs = [UInt8](repeating: 0, count: w * h)
        var stack = [start]
        theirs[start] = 255
        while let p = stack.popLast() {
            let x = p % w, y = p / w
            for (nx, ny) in [(x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1)] where nx >= 0 && nx < w && ny >= 0 && ny < h {
                let q = ny * w + nx
                if on[q] && theirs[q] == 0 { theirs[q] = 255; stack.append(q) }
            }
        }
        // A finger the small look lost is still theirs, and so are the soft edges, but never another body.
        var room = [UInt8](repeating: 0, count: w * h)
        let r = 4
        for y in 0..<h {
            for x in 0..<w where theirs[y * w + x] > 0 {
                for ny in max(0, y - r)...min(h - 1, y + r) {
                    for nx in max(0, x - r)...min(w - 1, x + r) where !(on[ny * w + nx] && theirs[ny * w + nx] == 0) { room[ny * w + nx] = 255 }
                }
            }
        }
        let image = CIImage(bitmapData: Data(room), bytesPerRow: w, size: CGSize(width: w, height: h), format: .L8, colorSpace: nil)
        return image.samplingLinear().transformed(by: CGAffineTransform(scaleX: size.width / Double(w), y: size.height / Double(h))).cropped(to: size)
    }

    /// How much each pixel of a frame is the speaker, white on black.
    func matte(_ buffer: CVPixelBuffer, _ shot: CIImage, _ size: CGRect, at t: Double) -> CIImage? {
        try? sequence.perform([person], on: buffer)
        guard let found = person.results?.first?.pixelBuffer else { return nil }
        // Only the one speaking: whoever else is in the shot, beside them or in the front row, stays off the page.
        let body = fitted(found, size)
            .applyingFilter("CIMultiplyCompositing", parameters: ["inputBackgroundImage": only(found, size, at: t)])
            .cropped(to: size)
        // What they hold is theirs too: a microphone, a pair of glasses. "Lift subject" sees those, along with the table and
        // the heads in front, so only what is near the speaker and above those is taken from it.
        var whole = body
        // Surely them: both looks at the frame agree on it.
        var sure = body.applyingFilter("CIColorMatrix", parameters: [
            "inputRVector": CIVector(x: 9, y: 0, z: 0, w: 0), "inputGVector": CIVector(x: 0, y: 9, z: 0, w: 0), "inputBVector": CIVector(x: 0, y: 0, z: 9, w: 0),
            "inputBiasVector": CIVector(x: -7.8, y: -7.8, z: -7.8, w: 0)
        ]).applyingFilter("CIColorClamp")
        let lift = VNGenerateForegroundInstanceMaskRequest()
        let handler = VNImageRequestHandler(cvPixelBuffer: buffer, orientation: .up, options: [:])
        try? handler.perform([lift])
        if let seen = lift.results?.first, let held = try? seen.generateScaledMaskForImage(forInstances: seen.allInstances, from: handler) {
            let near = body
                .applyingFilter("CIColorClamp", parameters: ["inputMinComponents": CIVector(x: 0, y: 0, z: 0, w: 1), "inputMaxComponents": CIVector(x: 1, y: 1, z: 1, w: 1)])
                .applyingFilter("CIMorphologyMaximum", parameters: ["inputRadius": size.height * 0.05])
                .cropped(to: size)
            let floor = size.height - spec.floor
            let above = CIFilter(name: "CILinearGradient", parameters: [
                "inputPoint0": CIVector(x: 0, y: floor + size.height * 0.03), "inputPoint1": CIVector(x: 0, y: floor + size.height * 0.07),
                "inputColor0": CIColor(red: 0, green: 0, blue: 0), "inputColor1": CIColor(red: 1, green: 1, blue: 1)
            ])!.outputImage!.cropped(to: size)
            let theirs = fitted(held, size)
                .applyingFilter("CIMultiplyCompositing", parameters: ["inputBackgroundImage": near])
                .applyingFilter("CIMultiplyCompositing", parameters: ["inputBackgroundImage": above])
            whole = theirs.applyingFilter("CIMaximumCompositing", parameters: ["inputBackgroundImage": body])
            sure = sure.applyingFilter("CIMultiplyCompositing", parameters: ["inputBackgroundImage": fitted(held, size)]).cropped(to: size)
        }
        // The gap between an arm and the body, or a microphone and the hair, still shows the screen behind them: what is
        // cold there and not surely them goes.
        // Words lit up on that screen go with it, and the glow around them.
        let glare = CIVector(x: 3.4, y: 3.4, z: 3.4, w: 0)
        let lit = shot.applyingFilter("CIColorMatrix", parameters: [
            "inputRVector": glare, "inputGVector": glare, "inputBVector": glare, "inputBiasVector": CIVector(x: -8.7, y: -8.7, z: -8.7, w: 0)
        ]).applyingFilter("CIColorClamp").clampedToExtent().applyingFilter("CIMorphologyMaximum", parameters: ["inputRadius": 9.0]).cropped(to: size)
            // About their head only: lower down, what is as bright as that is their shirt.
            .applyingFilter("CIMultiplyCompositing", parameters: ["inputBackgroundImage": aboveChin(size, at: t)]).cropped(to: size)
        // Well inside their outline what is as violet as the wall is still theirs: the lining of a jacket, the head of a microphone.
        let quarter = CGAffineTransform(scaleX: 0.25, y: 0.25)
        let deep = (faceAt(t)?.h ?? size.height * 0.15) * 0.25
        let small = whole.clampedToExtent().transformed(by: quarter).cropped(to: size.applying(quarter)).clampedToExtent()
            .applyingFilter("CIMorphologyMaximum", parameters: ["inputRadius": deep * 0.06])
        func outside(_ depth: Double) -> CIImage {
            small.applyingFilter("CIMorphologyMinimum", parameters: ["inputRadius": deep * (0.06 + depth)])
                .applyingFilter("CIGaussianBlur", parameters: ["inputRadius": 1.5])
                .transformed(by: CGAffineTransform(scaleX: 4, y: 4)).applyingFilter("CIColorInvert").cropped(to: size)
        }
        let cold = coloured(shot, coldCube)
        let red = CIVector(x: 1, y: 0, z: 0, w: 0), green = CIVector(x: 0, y: 1, z: 0, w: 0)
        // Well inside them a faint blue, or a line or a speck of it, is a glint on a microphone's head. A whole patch as blue as
        // the screen is the screen, seen past the microphone.
        let blue = cold.applyingFilter("CIColorMatrix", parameters: ["inputRVector": red, "inputGVector": red, "inputBVector": red])
        let plainly = CIVector(x: 5, y: 0, z: 0, w: 0)
        let patches = blue.applyingFilter("CIColorMatrix", parameters: [
            "inputRVector": plainly, "inputGVector": plainly, "inputBVector": plainly, "inputBiasVector": CIVector(x: -2.5, y: -2.5, z: -2.5, w: 0)
        ]).applyingFilter("CIColorClamp").clampedToExtent()
            .applyingFilter("CIMorphologyMinimum", parameters: ["inputRadius": 4.0])
            .applyingFilter("CIMorphologyMaximum", parameters: ["inputRadius": 7.0]).cropped(to: size)
            .applyingFilter("CIMinimumCompositing", parameters: ["inputBackgroundImage": blue])
        let screen = blue.applyingFilter("CIMultiplyCompositing", parameters: ["inputBackgroundImage": outside(0.3)])
            .applyingFilter("CIMaximumCompositing", parameters: ["inputBackgroundImage": patches])
        let wall = cold.applyingFilter("CIColorMatrix", parameters: ["inputRVector": green, "inputGVector": green, "inputBVector": green])
            .applyingFilter("CIMultiplyCompositing", parameters: ["inputBackgroundImage": outside(0.3)])
        let unsure = sure.applyingFilter("CIColorInvert")
        let holes = screen.applyingFilter("CIMaximumCompositing", parameters: ["inputBackgroundImage": wall])
            .applyingFilter("CIMaximumCompositing", parameters: ["inputBackgroundImage": lit])
            .clampedToExtent().applyingFilter("CIGaussianBlur", parameters: ["inputRadius": 1.4]).cropped(to: size)
            .applyingFilter("CIMultiplyCompositing", parameters: ["inputBackgroundImage": unsure])
            .applyingFilter("CIColorInvert").cropped(to: size)
        whole = whole.applyingFilter("CIMultiplyCompositing", parameters: ["inputBackgroundImage": holes]).cropped(to: size)
        // A seam in the wall or the edge of a screen is a line a few pixels across: nothing that thin is theirs unless
        // surely so.
        let wide = whole.clampedToExtent()
            .applyingFilter("CIMorphologyMinimum", parameters: ["inputRadius": 4.0])
            .applyingFilter("CIMorphologyMaximum", parameters: ["inputRadius": 4.0]).cropped(to: size)
        whole = whole.applyingFilter("CIMultiplyCompositing", parameters: ["inputBackgroundImage": sure])
            .applyingFilter("CIMaximumCompositing", parameters: ["inputBackgroundImage": wide]).cropped(to: size)
        // In a pixel, so none of the wall comes with them, and a hair of softness as a lens has.
        return whole
            .clampedToExtent()
            .applyingFilter("CIMorphologyMinimum", parameters: ["inputRadius": 1.5])
            .applyingFilter("CIGaussianBlur", parameters: ["inputRadius": 0.8])
            .cropped(to: size)
    }

    func placeAt(_ t: Double) -> StagePlace {
        let keys = spec.place
        guard let after = keys.firstIndex(where: { $0.t > t + 1e-6 }) else { return keys[keys.count - 1] }
        if after == 0 { return keys[0] }
        let a = keys[after - 1], b = keys[after]
        if b.cut == true { return a }
        let f = (t - a.t) / max(1e-6, b.t - a.t)
        return StagePlace(t: t, x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, k: a.k + (b.k - a.k) * f, cut: nil)
    }

    /// Lays an image over another by a grey mask.
    func through(_ image: CIImage, _ mask: CIImage, over back: CIImage) -> CIImage {
        image.applyingFilter("CIBlendWithMask", parameters: ["inputBackgroundImage": back, "inputMaskImage": mask])
    }

    private var masks: CVPixelBufferPool?

    /// Where the speaker is in a frame of the recording, worked out once and kept.
    func find(_ buffer: CVPixelBuffer, at t: Double) -> CIImage? {
        let shot = CIImage(cvPixelBuffer: buffer, options: [.colorSpace: NSNull()])
        guard let found = matte(buffer, shot, shot.extent, at: t) else { return nil }
        if masks == nil {
            CVPixelBufferPoolCreate(nil, nil, [
                kCVPixelBufferPixelFormatTypeKey: kCVPixelFormatType_32BGRA, kCVPixelBufferWidthKey: CVPixelBufferGetWidth(buffer),
                kCVPixelBufferHeightKey: CVPixelBufferGetHeight(buffer), kCVPixelBufferIOSurfacePropertiesKey: [:]
            ] as CFDictionary, &masks)
        }
        var kept: CVPixelBuffer?
        guard let pool = masks, CVPixelBufferPoolCreatePixelBuffer(nil, pool, &kept) == kCVReturnSuccess, let held = kept else { return found }
        ctx.render(found, to: held, bounds: shot.extent, colorSpace: nil)
        return CIImage(cvPixelBuffer: held, options: [.colorSpace: NSNull()])
    }

    /// What is there just before and just after was there in between: a microphone lost for a frame or two. Only while they
    /// stand still in the shot and the picture has not changed there, so neither a hand that waves nor a camera that turns
    /// leaves anything behind, and never where the screen behind them shows.
    func mended(_ now: StageSeen, _ before: [StageSeen], _ after: [StageSeen]) -> CIImage? {
        let was = before.compactMap { $0.theirs }, will = after.compactMap { $0.theirs }
        guard let mask = now.theirs, let last = before.last, let next = after.first, var a = was.first, var b = will.first else { return now.theirs }
        if let f = faceAt(last.t), let g = faceAt(next.t), abs(f.x - g.x) + abs(f.y - g.y) > f.h * 0.05 { return mask }
        for m in was.dropFirst() { a = m.applyingFilter("CIMaximumCompositing", parameters: ["inputBackgroundImage": a]) }
        for m in will.dropFirst() { b = m.applyingFilter("CIMaximumCompositing", parameters: ["inputBackgroundImage": b]) }
        func soft(_ shot: CVPixelBuffer) -> CIImage {
            CIImage(cvPixelBuffer: shot, options: [.colorSpace: NSNull()]).clampedToExtent()
                .applyingFilter("CIGaussianBlur", parameters: ["inputRadius": 3]).cropped(to: mask.extent)
        }
        let less = CIVector(x: -10, y: 0, z: 0, w: 0)
        func same(_ other: CVPixelBuffer) -> CIImage {
            soft(now.shot).applyingFilter("CIDifferenceBlendMode", parameters: ["inputBackgroundImage": soft(other)])
                .applyingFilter("CIMaximumComponent")
                .applyingFilter("CIColorMatrix", parameters: [
                    "inputRVector": less, "inputGVector": less, "inputBVector": less, "inputBiasVector": CIVector(x: 1.6, y: 1.6, z: 1.6, w: 0)
                ]).applyingFilter("CIColorClamp")
        }
        let blue = CIVector(x: -3, y: 0, z: 0, w: 0)
        let theirs = coloured(CIImage(cvPixelBuffer: now.shot, options: [.colorSpace: NSNull()]), coldCube)
            .applyingFilter("CIColorMatrix", parameters: [
                "inputRVector": blue, "inputGVector": blue, "inputBVector": blue, "inputBiasVector": CIVector(x: 1.6, y: 1.6, z: 1.6, w: 0)
            ]).applyingFilter("CIColorClamp")
        // Only what was surely there: the faint edge of a gap that comes and goes is left out.
        let sure = CIVector(x: 3, y: 0, z: 0, w: 0)
        return a.applyingFilter("CIMinimumCompositing", parameters: ["inputBackgroundImage": b])
            .applyingFilter("CIColorMatrix", parameters: [
                "inputRVector": sure, "inputGVector": sure, "inputBVector": sure, "inputBiasVector": CIVector(x: -1.8, y: -1.8, z: -1.8, w: 0)
            ]).applyingFilter("CIColorClamp")
            .applyingFilter("CIMultiplyCompositing", parameters: ["inputBackgroundImage": same(last.shot)])
            .applyingFilter("CIMultiplyCompositing", parameters: ["inputBackgroundImage": same(next.shot)])
            .applyingFilter("CIMultiplyCompositing", parameters: ["inputBackgroundImage": theirs])
            .applyingFilter("CIMaximumCompositing", parameters: ["inputBackgroundImage": mask]).cropped(to: mask.extent)
    }

    /// A strip of the wall with whoever stands in front of it filled in, from the wall either side of them.
    func bare(_ wall: CIImage, of theirs: CIImage, in strip: CGRect) -> CIImage {
        let them = theirs.clampedToExtent().applyingFilter("CIMorphologyMaximum", parameters: ["inputRadius": 24.0])
            .applyingFilter("CIGaussianBlur", parameters: ["inputRadius": 9]).cropped(to: strip)
        let kept = wall.cropped(to: strip)
        // See-through where they are, so a wide blur of it holds only the wall; then as solid again as it was. Sideways, since
        // a wall is lighter or darker by the row: from above and below, the fill would show as a stain.
        let filled = through(CIImage(color: CIColor.clear).cropped(to: strip), them, over: kept).clampedToExtent()
            .applyingFilter("CIMotionBlur", parameters: ["inputRadius": 150, "inputAngle": 0]).cropped(to: strip)
            .clampedToExtent().applyingFilter("CIGaussianBlur", parameters: ["inputRadius": 4]).cropped(to: strip)
            .applyingFilter("CIColorMatrix", parameters: ["inputAVector": CIVector(x: 0, y: 0, z: 0, w: 0), "inputBiasVector": CIVector(x: 0, y: 0, z: 0, w: 1)])
        return through(filled, them, over: kept)
    }

    /// The page at a moment, and where the speaker is on it.
    func frame(_ buffer: CVPixelBuffer, at t: Double, theirs: CIImage?) -> (page: CIImage, matte: CIImage) {
        let shot = CIImage(cvPixelBuffer: buffer, options: [.colorSpace: NSNull()])
        let size = shot.extent
        let black = CIImage(color: CIColor(red: 0, green: 0, blue: 0)).cropped(to: page)
        let p = placeAt(t)
        // Core Image counts up from the foot.
        let put = CGAffineTransform(translationX: p.x, y: page.height - p.y - size.height * p.k).scaledBy(x: p.k, y: p.k)
        func laid(_ image: CIImage) -> CIImage {
            image.clampedToExtent().samplingLinear().transformed(by: put, highQualityDownsample: true)
        }
        var out = backdrop
        if let room = spec.room, let table = roomCube {
            let window = CGRect(x: room[0], y: page.height - room[1] - room[3], width: room[2], height: room[3])
            var behind = coloured(shot, table).clampedToExtent()
            if let blur = spec.roomBlur, blur > 0 { behind = behind.applyingFilter("CIGaussianBlur", parameters: ["inputRadius": blur]) }
            behind = behind.cropped(to: size)
            if let above = spec.roomAbove, above > 0 {
                // Over the top of what was filmed, the top of it again the other way up, so a wall or a screen just goes on.
                let more = CGRect(x: 0, y: size.height, width: size.width, height: size.height * 0.25)
                // Without them on it: a head near the top of the picture would hang upside down over itself.
                let wall = theirs.map { bare(behind, of: $0, in: CGRect(x: 0, y: size.height * 0.75, width: size.width, height: size.height * 0.25)) } ?? behind
                behind = wall.transformed(by: CGAffineTransform(a: 1, b: 0, c: 0, d: -1, tx: 0, ty: size.height * 2)).cropped(to: more)
                    .composited(over: behind)
            }
            out = laid(behind).cropped(to: window).composited(over: out)
        }
        if let shade { out = shade.composited(over: out) }
        guard let found = theirs else { return ((over.map { $0.composited(over: out) } ?? out).cropped(to: page), black) }
        // Off the foot of what may show, and off the edges of what was filmed.
        let floor = size.height - spec.floor
        let kept = found.cropped(to: CGRect(x: 0, y: floor, width: size.width, height: spec.floor))
        let inner = found.clampedToExtent().applyingFilter("CIMorphologyMinimum", parameters: ["inputRadius": 20.0])
            .applyingFilter("CIGaussianBlur", parameters: ["inputRadius": 7]).cropped(to: size)
        var them = through(coloured(shot, cube), inner, over: coloured(shot, edgeCube))
        if let sharpen = spec.sharpen, sharpen > 0 {
            them = them.clampedToExtent().applyingFilter("CIUnsharpMask", parameters: ["inputRadius": 1.6, "inputIntensity": sharpen]).cropped(to: size)
        }
        var mask = kept.composited(over: CIImage(color: CIColor(red: 0, green: 0, blue: 0)).cropped(to: size))
            .transformed(by: put, highQualityDownsample: true)
            .composited(over: black).cropped(to: page)
        if let clip { mask = mask.applyingFilter("CIMultiplyCompositing", parameters: ["inputBackgroundImage": clip]).cropped(to: page) }
        if let s = spec.shadow {
            let cast = mask.transformed(by: CGAffineTransform(translationX: s.x, y: -s.y)).composited(over: black)
                .clampedToExtent().applyingFilter("CIGaussianBlur", parameters: ["inputRadius": s.blur]).cropped(to: page)
                .applyingFilter("CIColorMatrix", parameters: [
                    "inputRVector": CIVector(x: s.alpha, y: 0, z: 0, w: 0), "inputGVector": CIVector(x: 0, y: s.alpha, z: 0, w: 0),
                    "inputBVector": CIVector(x: 0, y: 0, z: s.alpha, w: 0)
                ])
            out = through(CIImage(color: CIColor(red: 0.10, green: 0.08, blue: 0.06)).cropped(to: page), cast, over: out)
        }
        out = spec.whole == true ? laid(them).cropped(to: page) : through(laid(them).cropped(to: page), mask, over: out)
        if let over { out = over.composited(over: out) }
        return (out.cropped(to: page), mask)
    }
}

/// A video file taking frames one at a time, at a steady rate.
final class StageFile {
    let writer: AVAssetWriter
    let input: AVAssetWriterInput
    let adaptor: AVAssetWriterInputPixelBufferAdaptor
    let fps: Double
    var n = 0

    init(_ path: String, width: Int, height: Int, fps: Double, codec: AVVideoCodecType, bits: Int) {
        let url = URL(fileURLWithPath: path)
        try? FileManager.default.removeItem(at: url)
        guard let w = try? AVAssetWriter(outputURL: url, fileType: .mp4) else { fail("could not write \(path)") }
        writer = w
        self.fps = fps
        input = AVAssetWriterInput(mediaType: .video, outputSettings: [
            AVVideoCodecKey: codec, AVVideoWidthKey: width, AVVideoHeightKey: height,
            AVVideoColorPropertiesKey: [
                AVVideoColorPrimariesKey: AVVideoColorPrimaries_ITU_R_709_2, AVVideoTransferFunctionKey: AVVideoTransferFunction_ITU_R_709_2,
                AVVideoYCbCrMatrixKey: AVVideoYCbCrMatrix_ITU_R_709_2
            ],
            // No frames out of order, so any moment of it is read exactly; a whole picture every half second.
            AVVideoCompressionPropertiesKey: [
                AVVideoAverageBitRateKey: bits, AVVideoAllowFrameReorderingKey: false, AVVideoMaxKeyFrameIntervalKey: Int(fps / 2)
            ]
        ])
        input.expectsMediaDataInRealTime = false
        adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: [
            kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
            kCVPixelBufferWidthKey as String: width, kCVPixelBufferHeightKey as String: height,
            kCVPixelBufferIOSurfacePropertiesKey as String: [:]
        ])
        writer.add(input)
        guard writer.startWriting() else { fail("could not write \(path): \(writer.error?.localizedDescription ?? "")") }
        writer.startSession(atSourceTime: .zero)
    }

    func at(_ frame: Int) -> CMTime {
        CMTime(value: CMTimeValue((Double(frame) * 600_000 / fps).rounded()), timescale: 600_000)
    }

    func buffer() -> CVPixelBuffer {
        var b: CVPixelBuffer?
        guard let pool = adaptor.pixelBufferPool, CVPixelBufferPoolCreatePixelBuffer(nil, pool, &b) == kCVReturnSuccess, let made = b else { fail("out of memory") }
        return made
    }

    func write(_ b: CVPixelBuffer) {
        while !input.isReadyForMoreMediaData { Thread.sleep(forTimeInterval: 0.002) }
        guard adaptor.append(b, withPresentationTime: at(n)) else {
            fail("could not write a frame: \(writer.error?.localizedDescription ?? "")")
        }
        n += 1
    }

    func close() {
        input.markAsFinished()
        writer.endSession(atSourceTime: at(n))
        let done = DispatchSemaphore(value: 0)
        writer.finishWriting { done.signal() }
        done.wait()
        if writer.status != .completed { fail("could not finish the file: \(writer.error?.localizedDescription ?? "")") }
    }
}

/// A frame of the recording and where the speaker is in it.
struct StageSeen {
    let shot: CVPixelBuffer
    let t: Double
    let theirs: CIImage?
}

struct StageMade: Encodable {
    let frames: Int
}

/// Cuts the speaker out of the stretches a clip plays and stands them on its page, frame by frame.
func runStage(_ a: [String]) -> Never {
    guard #available(macOS 14.0, *) else { fail("cutting a speaker out needs macOS 14") }
    guard a.count >= 2, let json = FileManager.default.contents(atPath: a[1]) else { fail("usage: chopshop-vision --stage <spec.json>") }
    let spec: StageSpec
    do { spec = try JSONDecoder().decode(StageSpec.self, from: json) } catch { fail("the stage could not be read: \(error)") }
    guard !spec.runs.isEmpty, !spec.place.isEmpty, spec.fps > 0 else { fail("a stage with nothing on it") }
    let asset = AVURLAsset(url: URL(fileURLWithPath: spec.video))
    guard let track = asset.tracks(withMediaType: .video).first else { fail("no picture in the recording") }

    let stage = Stage(spec)
    let out = StageFile(spec.out, width: spec.width, height: spec.height, fps: spec.fps, codec: .hevc, bits: 28_000_000)
    let matte = StageFile(spec.matte, width: spec.width, height: spec.height, fps: spec.fps, codec: .h264, bits: 8_000_000)
    let total = Int((spec.duration * spec.fps).rounded())
    var lastPage: CVPixelBuffer?
    var lastMatte: CVPixelBuffer?
    var made = 0
    let nothing = (page: out.buffer(), matte: matte.buffer())
    for b in [nothing.page, nothing.matte] {
        stage.ctx.render(CIImage(color: CIColor(red: 0, green: 0, blue: 0)).cropped(to: stage.page), to: b, bounds: stage.page, colorSpace: nil)
    }

    for run in spec.runs.sorted(by: { $0.from < $1.from }) {
        // The page's own frames inside the stretch, a couple over each end.
        let first = max(0, Int(((run.from - spec.offset) * spec.fps).rounded(.down)) - 2)
        let end = min(total, Int(((run.to - spec.offset) * spec.fps).rounded(.up)) + 3)
        if end <= out.n { continue }
        guard let reader = try? AVAssetReader(asset: asset) else { fail("could not read the recording") }
        let from = max(0, spec.offset + Double(max(first, out.n)) / spec.fps - 0.05)
        reader.timeRange = CMTimeRange(start: CMTime(seconds: from, preferredTimescale: 6000), duration: CMTime(seconds: spec.offset + Double(end) / spec.fps - from + 0.2, preferredTimescale: 6000))
        let frames = AVAssetReaderTrackOutput(track: track, outputSettings: [
            kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA, kCVPixelBufferIOSurfacePropertiesKey as String: [:]
        ])
        frames.alwaysCopiesSampleData = false
        reader.add(frames)
        guard reader.startReading() else { fail("could not read the recording: \(reader.error?.localizedDescription ?? "")") }
        var held: (CVPixelBuffer, Double)?
        var next = frames.copyNextSampleBuffer()
        // Up to this stretch the last frame holds a moment, and then nothing: a story left out in the middle is minutes nobody
        // sees, and the picture kept through it made the page three times the size.
        for i in 0..<max(0, first - out.n) {
            guard let p = lastPage, let m = lastMatte else { break }
            out.write(i < 6 ? p : nothing.page)
            matte.write(i < 6 ? m : nothing.matte)
        }
        // Two frames behind the reading, so each is drawn knowing the ones after it.
        var before: [StageSeen] = []
        var waiting: [StageSeen] = []
        func draw() {
            let now = waiting.removeFirst()
            let f = stage.frame(now.shot, at: now.t, theirs: stage.mended(now, before, waiting))
            let p = out.buffer(), m = matte.buffer()
            stage.ctx.render(f.page, to: p, bounds: stage.page, colorSpace: nil)
            stage.ctx.render(f.matte, to: m, bounds: stage.page, colorSpace: nil)
            out.write(p)
            matte.write(m)
            lastPage = p
            lastMatte = m
            before = Array((before + [now]).suffix(2))
            made += 1
            if made % 15 == 0 { FileHandle.standardError.write("frame \(out.n) of \(total)\n".data(using: .utf8)!) }
        }
        for n in out.n..<max(out.n, end) {
            autoreleasepool {
                let t = spec.offset + Double(n) / spec.fps
                // The frame of the recording on screen at this moment: the last one to have started.
                while let s = next {
                    let at = CMTimeGetSeconds(CMSampleBufferGetPresentationTimeStamp(s))
                    if held != nil && at > t + 0.004 { break }
                    if let b = CMSampleBufferGetImageBuffer(s) { held = (b, at) }
                    next = frames.copyNextSampleBuffer()
                }
                guard let (shot, _) = held else { fail("the recording has no picture at \(t)") }
                waiting.append(StageSeen(shot: shot, t: t, theirs: stage.find(shot, at: t)))
                if waiting.count > 2 { draw() }
            }
        }
        while !waiting.isEmpty { autoreleasepool { draw() } }
        reader.cancelReading()
    }
    while out.n < total, let p = lastPage, let m = lastMatte { out.write(p); matte.write(m) }
    out.close()
    matte.close()
    emit(StageMade(frames: out.n))
}

/** The base of somebody's neck and their two shoulders, where Vision is sure of them, as shares of the picture. */
struct Shoulders: Codable {
    let nx: Double
    let ny: Double
    let lx: Double
    let ly: Double
    let rx: Double
    let ry: Double
    let sure: Double
}

struct Look: Codable {
    let t: Double
    let faces: [Face]
    let shoulders: [Shoulders]
    /** Where the hair over the biggest face starts, as a share of the picture's height: looked for once a second, as hair stays put. */
    let hair: Double?
}

/// The top of the hair over a face: the first row down where most of the people in the picture's own cut-out are, over it.
func hairOver(_ face: Face, _ picture: CVPixelBuffer) -> Double? {
    let request = VNGeneratePersonSegmentationRequest()
    request.qualityLevel = .balanced
    request.outputPixelFormat = kCVPixelFormatType_OneComponent8
    try? VNImageRequestHandler(cvPixelBuffer: picture, orientation: .up, options: [:]).perform([request])
    guard let found = request.results?.first?.pixelBuffer else { return nil }
    CVPixelBufferLockBaseAddress(found, .readOnly)
    defer { CVPixelBufferUnlockBaseAddress(found, .readOnly) }
    guard let base = CVPixelBufferGetBaseAddress(found)?.assumingMemoryBound(to: UInt8.self) else { return nil }
    let w = CVPixelBufferGetWidth(found), h = CVPixelBufferGetHeight(found), row = CVPixelBufferGetBytesPerRow(found)
    let from = max(0, Int((face.x + face.w * 0.1) * Double(w))), to = min(w - 1, Int((face.x + face.w * 0.9) * Double(w)))
    let first = max(0, Int((face.y - face.h * 1.2) * Double(h))), last = min(h - 1, Int((face.y + face.h * 0.5) * Double(h)))
    guard to > from, last > first else { return nil }
    for y in first...last {
        var on = 0
        for x in from...to where base[y * row + x] > 128 { on += 1 }
        if on * 3 >= to - from { return Double(y) / Double(h) }
    }
    return nil
}

/// Where the faces are through a stretch of a video, read straight through rather than sought a moment at a time: a
/// recording with a whole picture only every few seconds is many times faster read this way.

func runFaces(_ a: [String]) -> Never {
    guard a.count >= 5, let start = Double(a[2]), let length = Double(a[3]), let hz = Double(a[4]), hz > 0 else {
        fail("usage: chopshop-vision --faces <video> <startSec> <durationSec> <samplesPerSec>")
    }
    let asset = AVURLAsset(url: URL(fileURLWithPath: a[1]))
    guard let track = asset.tracks(withMediaType: .video).first, let reader = try? AVAssetReader(asset: asset) else { fail("no picture in the recording") }
    let w = abs(track.naturalSize.width), h = abs(track.naturalSize.height)
    // Faces are found as well on a small picture.
    let k = min(1, 960 / max(1, max(w, h)))
    reader.timeRange = CMTimeRange(start: CMTime(seconds: max(0, start), preferredTimescale: 6000), duration: CMTime(seconds: length, preferredTimescale: 6000))
    let frames = AVAssetReaderTrackOutput(track: track, outputSettings: [
        kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
        kCVPixelBufferWidthKey as String: Int(w * k / 2) * 2, kCVPixelBufferHeightKey as String: Int(h * k / 2) * 2
    ])
    frames.alwaysCopiesSampleData = false
    reader.add(frames)
    guard reader.startReading() else { fail("could not read the recording: \(reader.error?.localizedDescription ?? "")") }
    var out: [Look] = []
    var due = 0.0
    var looked = 0.0
    while let s = frames.copyNextSampleBuffer() {
        autoreleasepool {
            let t = CMTimeGetSeconds(CMSampleBufferGetPresentationTimeStamp(s)) - start
            guard t >= due - 0.002, let picture = CMSampleBufferGetImageBuffer(s) else { return }
            while due <= t + 0.002 { due += 1 / hz }
            let request = VNDetectFaceRectanglesRequest()
            let pose = VNDetectHumanBodyPoseRequest()
            try? VNImageRequestHandler(cvPixelBuffer: picture, orientation: .up, options: [:]).perform([request, pose])
            let faces = (request.results ?? []).map { f -> Face in
                let b = f.boundingBox
                return Face(x: Double(b.origin.x), y: Double(1 - b.origin.y - b.height), w: Double(b.width), h: Double(b.height))
            }
            let shoulders = (pose.results ?? []).compactMap { p -> Shoulders? in
                guard let neck = try? p.recognizedPoint(.neck), let l = try? p.recognizedPoint(.leftShoulder), let r = try? p.recognizedPoint(.rightShoulder) else { return nil }
                let sure = Double(min(neck.confidence, min(l.confidence, r.confidence)))
                guard sure > 0.2 else { return nil }
                return Shoulders(nx: Double(neck.location.x), ny: Double(1 - neck.location.y), lx: Double(l.location.x), ly: Double(1 - l.location.y), rx: Double(r.location.x), ry: Double(1 - r.location.y), sure: sure)
            }
            var hair: Double?
            if t >= looked, let face = faces.max(by: { $0.h < $1.h }) {
                hair = hairOver(face, picture)
                looked = t + 1
            }
            out.append(Look(t: t, faces: faces, shoulders: shoulders, hair: hair))
        }
    }
    emit(out)
}
