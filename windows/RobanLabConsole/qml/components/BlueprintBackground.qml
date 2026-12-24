import QtQuick

Rectangle {
    id: root
    color: pal.bg
    enabled: false

    Canvas {
        id: canvas
        anchors.fill: parent
        onPaint: {
            var ctx = getContext("2d");
            ctx.reset();
            ctx.clearRect(0, 0, width, height);
            ctx.strokeStyle = Qt.rgba(pal.blue.r, pal.blue.g, pal.blue.b, 0.07);
            ctx.lineWidth = 0.5;
            var spacing = 26;
            for (var x = 0; x <= width; x += spacing) {
                ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, height); ctx.stroke();
            }
            for (var y = 0; y <= height; y += spacing) {
                ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(width, y); ctx.stroke();
            }
        }
    }
    Connections {
        target: pal
        function onChanged() { canvas.requestPaint(); }
    }
    onWidthChanged: canvas.requestPaint()
    onHeightChanged: canvas.requestPaint()
}
