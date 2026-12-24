import QtQuick

Item {
    id: root
    property real size: 12
    property color color: pal.accent
    width: size
    height: size

    function toHex(c) {
        function h(v) {
            var s = Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16);
            return s.length < 2 ? "0" + s : s;
        }
        return "#" + h(c.r) + h(c.g) + h(c.b);
    }

    Image {
        anchors.fill: parent
        sourceSize.width: 64
        sourceSize.height: 64
        smooth: true
        source: {
            var inner = '<path d="M21 12a9 9 0 1 1-6.219-8.56" />';
            var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="'
                + root.toHex(root.color) + '" stroke-width="2.4" stroke-linecap="round">' + inner + '</svg>';
            return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
        }
    }
    RotationAnimator on rotation {
        from: 0; to: 360; duration: 900; loops: Animation.Infinite
        running: root.visible
        direction: RotationAnimator.Clockwise
    }
}
