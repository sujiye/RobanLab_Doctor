import QtQuick
import "../icons.js" as Icons

Item {
    id: root
    property string name: ""
    property color color: pal.text
    property real size: 12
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
        sourceSize.width: 96
        sourceSize.height: 96
        fillMode: Image.PreserveAspectFit
        smooth: true
        source: {
            var inner = Icons.get(root.name);
            var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="'
                + root.toHex(root.color)
                + '" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">'
                + inner + '</svg>';
            return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
        }
    }
}
