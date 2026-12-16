#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DIST_DIR="${SCRIPT_DIR}/dist"
APP_NAME="Gitamesh Monitor"
APP_BUNDLE="${DIST_DIR}/${APP_NAME}.app"
CONTENTS_DIR="${APP_BUNDLE}/Contents"
MACOS_DIR="${CONTENTS_DIR}/MacOS"
RESOURCES_DIR="${CONTENTS_DIR}/Resources"
ICONSET_DIR="${DIST_DIR}/AppIcon.iconset"

mkdir -p "${DIST_DIR}" "${MACOS_DIR}" "${RESOURCES_DIR}" "${ICONSET_DIR}"

echo "==> Compiling GitameshMenuBar.swift..."
swiftc -parse-as-library -O "${SCRIPT_DIR}/GitameshMenuBar.swift" -o "${DIST_DIR}/GitameshMenuBar"
cp "${DIST_DIR}/GitameshMenuBar" "${MACOS_DIR}/GitameshMenuBar"
chmod +x "${MACOS_DIR}/GitameshMenuBar"

echo "==> Generating AppIcon.icns..."
swift - << 'SWIFT_ICON' "${ICONSET_DIR}"
import AppKit
import Foundation

let iconsetPath = CommandLine.arguments[1]
let sizes: [(String, Int)] = [
    ("icon_16x16.png", 16),
    ("icon_16x16@2x.png", 32),
    ("icon_32x32.png", 32),
    ("icon_32x32@2x.png", 64),
    ("icon_128x128.png", 128),
    ("icon_128x128@2x.png", 256),
    ("icon_256x256.png", 256),
    ("icon_256x256@2x.png", 512),
    ("icon_512x512.png", 512),
    ("icon_512x512@2x.png", 1024)
]

for (name, px) in sizes {
    let rep = NSBitmapImageRep(
        bitmapDataPlanes: nil,
        pixelsWide: px,
        pixelsHigh: px,
        bitsPerSample: 8,
        samplesPerPixel: 4,
        hasAlpha: true,
        isPlanar: false,
        colorSpaceName: .deviceRGB,
        bytesPerRow: 0,
        bitsPerPixel: 0
    )!
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)

    let rect = NSRect(x: 0, y: 0, width: px, height: px)
    let inset = CGFloat(px) * 0.06
    let bgRect = rect.insetBy(dx: inset, dy: inset)
    let radius = CGFloat(px) * 0.22

    let bgPath = NSBezierPath(roundedRect: bgRect, xRadius: radius, yRadius: radius)
    NSColor(calibratedRed: 0.08, green: 0.09, blue: 0.12, alpha: 1.0).setFill()
    bgPath.fill()

    // Draw mesh triangle + nodes in emerald/orange
    let strokeWidth = max(1.5, CGFloat(px) * 0.055)
    let p1 = NSPoint(x: CGFloat(px) * 0.50, y: CGFloat(px) * 0.74)
    let p2 = NSPoint(x: CGFloat(px) * 0.26, y: CGFloat(px) * 0.30)
    let p3 = NSPoint(x: CGFloat(px) * 0.74, y: CGFloat(px) * 0.30)

    let meshPath = NSBezierPath()
    meshPath.lineWidth = strokeWidth
    meshPath.move(to: p1)
    meshPath.line(to: p2)
    meshPath.line(to: p3)
    meshPath.close()
    NSColor(calibratedRed: 0.20, green: 0.83, blue: 0.60, alpha: 1.0).setStroke()
    meshPath.stroke()

    let nodeRadius = max(2.0, CGFloat(px) * 0.075)
    for (idx, pt) in [p1, p2, p3].enumerated() {
        let nodeRect = NSRect(
            x: pt.x - nodeRadius,
            y: pt.y - nodeRadius,
            width: nodeRadius * 2,
            height: nodeRadius * 2
        )
        let dot = NSBezierPath(ovalIn: nodeRect)
        if idx == 0 {
            NSColor(calibratedRed: 0.88, green: 0.48, blue: 0.24, alpha: 1.0).setFill()
        } else {
            NSColor(calibratedRed: 0.20, green: 0.83, blue: 0.60, alpha: 1.0).setFill()
        }
        dot.fill()
    }

    NSGraphicsContext.restoreGraphicsState()
    if let png = rep.representation(using: .png, properties: [:]) {
        let outUrl = URL(fileURLWithPath: iconsetPath).appendingPathComponent(name)
        try? png.write(to: outUrl)
    }
}
SWIFT_ICON

iconutil -c icns "${ICONSET_DIR}" -o "${RESOURCES_DIR}/AppIcon.icns" || true
rm -rf "${ICONSET_DIR}"

echo "==> Writing Info.plist..."
cat > "${CONTENTS_DIR}/Info.plist" << 'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key>
  <string>Gitamesh Monitor</string>
  <key>CFBundleDisplayName</key>
  <string>Gitamesh Monitor</string>
  <key>CFBundleIdentifier</key>
  <string>dev.gitamesh.monitor</string>
  <key>CFBundleVersion</key>
  <string>0.1.0</string>
  <key>CFBundleShortVersionString</key>
  <string>0.1.0</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleExecutable</key>
  <string>GitameshMenuBar</string>
  <key>CFBundleIconFile</key>
  <string>AppIcon</string>
  <key>LSMinimumSystemVersion</key>
  <string>13.0</string>
  <key>NSHighResolutionCapable</key>
  <true/>
  <key>LSApplicationCategoryType</key>
  <string>public.app-category.developer-tools</string>
</dict>
</plist>
EOF

printf "APPL????" > "${CONTENTS_DIR}/PkgInfo"

echo "==> Codesigning ${APP_BUNDLE} (ad-hoc)..."
codesign --force --deep --sign - "${APP_BUNDLE}" >/dev/null 2>&1 || true

echo "==> Built ${APP_BUNDLE}"
