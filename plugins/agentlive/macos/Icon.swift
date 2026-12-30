import AppKit

// Render the same SVG as the web UI, on a warm macOS icon tile.
let logo = NSImage(contentsOfFile: CommandLine.arguments[1])!
let iconset = URL(fileURLWithPath: CommandLine.arguments[2], isDirectory: true)
let tile = NSBezierPath(roundedRect: NSRect(x: 100, y: 100, width: 824, height: 824), xRadius: 184, yRadius: 184)
let paper = NSGradient(starting: NSColor(srgbRed: 1, green: 0.996, blue: 0.98, alpha: 1),
                       ending: NSColor(srgbRed: 1, green: 0.93, blue: 0.85, alpha: 1))!
for size in [16, 32, 128, 256, 512] {
    for scale in [1, 2] {
        let n = size * scale
        let pixels = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: n, pixelsHigh: n, bitsPerSample: 8,
                                     samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
                                     colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
        let context = NSGraphicsContext(bitmapImageRep: pixels)!
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = context
        context.cgContext.scaleBy(x: CGFloat(n) / 1024, y: CGFloat(n) / 1024)
        NSGraphicsContext.saveGraphicsState()
        let shadow = NSShadow()
        shadow.shadowOffset = NSSize(width: 0, height: -CGFloat(n) * 0.016)
        shadow.shadowBlurRadius = CGFloat(n) * 0.03
        shadow.shadowColor = NSColor.black.withAlphaComponent(0.19)
        shadow.set()
        NSColor.white.setFill()
        tile.fill()
        NSGraphicsContext.restoreGraphicsState()
        paper.draw(in: tile, angle: -90)
        context.imageInterpolation = .none
        logo.draw(in: NSRect(x: 212, y: 292, width: 600, height: 480))
        NSGraphicsContext.restoreGraphicsState()
        let suffix = scale == 2 ? "@2x" : ""
        let name = "icon_\(size)x\(size)\(suffix).png"
        try pixels.representation(using: .png, properties: [:])!.write(to: iconset.appendingPathComponent(name))
    }
}
