import AppKit
import CoreGraphics
import Foundation

// Renders the exact vector Fireside logo into a 1024x1024 PNG using CoreGraphics
let size = 1024
let rep = NSBitmapImageRep(
    bitmapDataPlanes: nil,
    pixelsWide: size,
    pixelsHigh: size,
    bitsPerSample: 8,
    samplesPerPixel: 4,
    hasAlpha: true,
    isPlanar: false,
    colorSpaceName: .deviceRGB,
    bytesPerRow: 0,
    bitsPerPixel: 0
)!

NSGraphicsContext.saveGraphicsState()
let nsCtx = NSGraphicsContext(bitmapImageRep: rep)!
NSGraphicsContext.current = nsCtx
let ctx = nsCtx.cgContext
let s = CGFloat(size) / 256.0
ctx.scaleBy(x: s, y: s)
// Flip Y to match SVG coordinates
ctx.translateBy(x: 0, y: 256)
ctx.scaleBy(x: 1, y: -1)

let cs = CGColorSpaceCreateDeviceRGB()

// 1. Squircle clip
let tile = NSBezierPath(roundedRect: NSRect(x: 12, y: 12, width: 232, height: 232), xRadius: 54, yRadius: 54)
ctx.saveGState()
tile.addClip()

// Background linear gradient
let bgGrad = CGGradient(colorsSpace: cs, colors: [
    CGColor(red: 0.16, green: 0.11, blue: 0.21, alpha: 1),
    CGColor(red: 0.10, green: 0.08, blue: 0.14, alpha: 1),
    CGColor(red: 0.07, green: 0.06, blue: 0.10, alpha: 1),
] as CFArray, locations: [0, 0.55, 1])!
ctx.drawLinearGradient(bgGrad, start: CGPoint(x: 0, y: 0), end: CGPoint(x: 256, y: 256), options: [])

// Warm ambient radial glow
let glowGrad = CGGradient(colorsSpace: cs, colors: [
    CGColor(red: 1.0, green: 0.42, blue: 0.29, alpha: 0.52),
    CGColor(red: 0.66, green: 0.33, blue: 0.97, alpha: 0.18),
    CGColor(red: 0.07, green: 0.06, blue: 0.10, alpha: 0),
] as CFArray, locations: [0, 0.55, 1])!
ctx.drawRadialGradient(glowGrad, startCenter: CGPoint(x: 128, y: 158), startRadius: 6, endCenter: CGPoint(x: 128, y: 158), endRadius: 125, options: [])

ctx.restoreGState()

// Subtle rim stroke (clean inner bevel)
tile.lineWidth = 1.6
NSColor(red: 1.0, green: 0.72, blue: 0.56, alpha: 0.14).setStroke()
tile.stroke()

// 2. Subtle sound-wave arcs
ctx.setLineCap(.round)
ctx.setLineWidth(5)
ctx.setStrokeColor(CGColor(red: 0.98, green: 0.75, blue: 0.14, alpha: 0.38))
ctx.beginPath()
ctx.move(to: CGPoint(x: 60, y: 148))
ctx.addCurve(to: CGPoint(x: 62, y: 100), control1: CGPoint(x: 52, y: 134), control2: CGPoint(x: 52, y: 114))
ctx.strokePath()

ctx.setStrokeColor(CGColor(red: 0.96, green: 0.25, blue: 0.37, alpha: 0.40))
ctx.beginPath()
ctx.move(to: CGPoint(x: 196, y: 148))
ctx.addCurve(to: CGPoint(x: 194, y: 100), control1: CGPoint(x: 204, y: 134), control2: CGPoint(x: 204, y: 114))
ctx.strokePath()

// 3. Outer flame path (Voice 1)
func drawFlamePath(_ ctx: CGContext, path: CGMutablePath, colors: [CGColor], start: CGPoint, end: CGPoint) {
    ctx.saveGState()
    ctx.addPath(path)
    ctx.clip()
    let grad = CGGradient(colorsSpace: cs, colors: colors as CFArray, locations: [0, 0.48, 1])!
    ctx.drawLinearGradient(grad, start: start, end: end, options: [])
    ctx.restoreGState()
}

let outer = CGMutablePath()
outer.move(to: CGPoint(x: 128, y: 40))
outer.addCurve(to: CGPoint(x: 100, y: 98), control1: CGPoint(x: 130, y: 68), control2: CGPoint(x: 114, y: 82))
outer.addCurve(to: CGPoint(x: 78, y: 163), control1: CGPoint(x: 81, y: 120), control2: CGPoint(x: 72, y: 140))
outer.addCurve(to: CGPoint(x: 128, y: 204), control1: CGPoint(x: 85, y: 188), control2: CGPoint(x: 106, y: 204))
outer.addCurve(to: CGPoint(x: 180, y: 160), control1: CGPoint(x: 153, y: 204), control2: CGPoint(x: 175, y: 186))
outer.addCurve(to: CGPoint(x: 151, y: 86), control1: CGPoint(x: 186, y: 130), control2: CGPoint(x: 170, y: 103))
outer.addCurve(to: CGPoint(x: 137, y: 119), control1: CGPoint(x: 153, y: 101), control2: CGPoint(x: 147, y: 113))
outer.addCurve(to: CGPoint(x: 128, y: 40), control1: CGPoint(x: 138, y: 95), control2: CGPoint(x: 135, y: 68))
outer.closeSubpath()

drawFlamePath(ctx, path: outer, colors: [
    CGColor(red: 0.96, green: 0.25, blue: 0.37, alpha: 1),
    CGColor(red: 1.0, green: 0.42, blue: 0.24, alpha: 1),
    CGColor(red: 0.98, green: 0.75, blue: 0.14, alpha: 1),
], start: CGPoint(x: 68, y: 204), end: CGPoint(x: 188, y: 44))

// 4. Intertwined flame wave (Voice 2)
let mid = CGMutablePath()
mid.move(to: CGPoint(x: 116, y: 96))
mid.addCurve(to: CGPoint(x: 95, y: 153), control1: CGPoint(x: 104, y: 114), control2: CGPoint(x: 92, y: 130))
mid.addCurve(to: CGPoint(x: 132, y: 190), control1: CGPoint(x: 98, y: 175), control2: CGPoint(x: 114, y: 190))
mid.addCurve(to: CGPoint(x: 168, y: 156), control1: CGPoint(x: 152, y: 190), control2: CGPoint(x: 166, y: 175))
mid.addCurve(to: CGPoint(x: 146, y: 108), control1: CGPoint(x: 170, y: 135), control2: CGPoint(x: 159, y: 118))
mid.addCurve(to: CGPoint(x: 129, y: 136), control1: CGPoint(x: 145, y: 122), control2: CGPoint(x: 138, y: 131))
mid.addCurve(to: CGPoint(x: 116, y: 96), control1: CGPoint(x: 129, y: 122), control2: CGPoint(x: 125, y: 109))
mid.closeSubpath()

drawFlamePath(ctx, path: mid, colors: [
    CGColor(red: 1.0, green: 0.48, blue: 0.35, alpha: 0.92),
    CGColor(red: 0.98, green: 0.75, blue: 0.14, alpha: 0.94),
    CGColor(red: 1.0, green: 0.94, blue: 0.54, alpha: 0.96),
], start: CGPoint(x: 184, y: 200), end: CGPoint(x: 86, y: 86))

// 5. Inner hearth spark
let spark = CGMutablePath()
spark.move(to: CGPoint(x: 128, y: 128))
spark.addCurve(to: CGPoint(x: 112, y: 162), control1: CGPoint(x: 122, y: 140), control2: CGPoint(x: 112, y: 148))
spark.addCurve(to: CGPoint(x: 128, y: 182), control1: CGPoint(x: 112, y: 173), control2: CGPoint(x: 119, y: 182))
spark.addCurve(to: CGPoint(x: 144, y: 162), control1: CGPoint(x: 137, y: 182), control2: CGPoint(x: 144, y: 173))
spark.addCurve(to: CGPoint(x: 128, y: 128), control1: CGPoint(x: 144, y: 148), control2: CGPoint(x: 134, y: 140))
spark.closeSubpath()

drawFlamePath(ctx, path: spark, colors: [
    CGColor(red: 1.0, green: 0.95, blue: 0.78, alpha: 0.98),
    CGColor(red: 1.0, green: 1.0, blue: 1.0, alpha: 1.0),
    CGColor(red: 1.0, green: 1.0, blue: 1.0, alpha: 1.0),
], start: CGPoint(x: 128, y: 182), end: CGPoint(x: 128, y: 128))

// 6. Floating ember dots
ctx.setFillColor(CGColor(red: 0.98, green: 0.75, blue: 0.14, alpha: 0.9))
ctx.fillEllipse(in: CGRect(x: 91, y: 53, width: 10, height: 10))
ctx.setFillColor(CGColor(red: 0.98, green: 0.44, blue: 0.52, alpha: 0.85))
ctx.fillEllipse(in: CGRect(x: 162, y: 60, width: 7.5, height: 7.5))

NSGraphicsContext.restoreGraphicsState()

let outPath = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "icon_1024.png"
let png = rep.representation(using: .png, properties: [:])!
try png.write(to: URL(fileURLWithPath: outPath))
print("ICON_PNG_OK \(outPath)")
