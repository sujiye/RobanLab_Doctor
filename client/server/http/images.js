'use strict';

function detectCompleteImageFormat(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 16) return null;

  // 1) PNG：完整逐块解析，校验 IHDR 宽高、IDAT 存在及完整 IEND（含 4 字节 CRC）
  if (buffer.length >= 33 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    let offset = 8;
    let seenIhdr = false;
    let seenIdat = false;
    let seenIend = false;
    while (offset < buffer.length) {
      if (offset + 12 > buffer.length) return null;
      const chunkLen = buffer.readUInt32BE(offset);
      const chunkType = buffer.subarray(offset + 4, offset + 8).toString('ascii');
      const chunkEnd = offset + 12 + chunkLen;
      if (chunkEnd > buffer.length) return null;
      if (offset === 8) {
        if (chunkType !== 'IHDR' || chunkLen !== 13) return null;
        if (buffer.readUInt32BE(offset + 8) <= 0 || buffer.readUInt32BE(offset + 12) <= 0) return null;
        seenIhdr = true;
      } else if (chunkType === 'IDAT') {
        if (chunkLen > 0) seenIdat = true;
      } else if (chunkType === 'IEND') {
        if (chunkLen !== 0) return null;
        // IEND 空块的固定 IEEE CRC-32 为 AE 42 60 82，防止截断尾部 CRC
        if (!buffer.subarray(offset + 8, offset + 12).equals(Buffer.from([0xae, 0x42, 0x60, 0x82]))) return null;
        seenIend = true;
        offset = chunkEnd;
        break;
      }
      offset = chunkEnd;
    }
    return (seenIhdr && seenIdat && seenIend && offset === buffer.length) ? 'png' : null;
  }

  // 2) JPEG：严格按段/熵流解析，跳过 COM/APP 等元数据段，防止注释内嵌 FF D9 伪造 EOI
  if (buffer[0] === 0xff && buffer[1] === 0xd8) {
    let offset = 2;
    let seenSof = false;
    let seenSos = false;
    while (offset < buffer.length) {
      if (buffer[offset] !== 0xff) return null;
      while (offset < buffer.length && buffer[offset] === 0xff) offset += 1;
      if (offset >= buffer.length) return null;
      const marker = buffer[offset];
      offset += 1;
      if (marker === 0xd9) {
        return (seenSof && seenSos) ? 'jpg' : null;
      }
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (offset + 2 > buffer.length) return null;
      const segLen = buffer.readUInt16BE(offset);
      if (segLen < 2 || offset + segLen > buffer.length) return null;
      if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) ||
          (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)) {
        if (segLen < 9) return null;
        const h = buffer.readUInt16BE(offset + 3);
        const w = buffer.readUInt16BE(offset + 5);
        if (w <= 0 || h <= 0) return null;
        seenSof = true;
      }
      offset += segLen;
      if (marker === 0xda) {
        seenSos = true;
        // 扫描熵编码数据，跳过字节填充 FF 00 与复位标记 FF D0..D7，直到真正的下一标记
        while (offset < buffer.length) {
          if (buffer[offset] !== 0xff) {
            offset += 1;
            continue;
          }
          let mPos = offset + 1;
          while (mPos < buffer.length && buffer[mPos] === 0xff) mPos += 1;
          if (mPos >= buffer.length) return null;
          const nextMarker = buffer[mPos];
          if (nextMarker === 0x00 || (nextMarker >= 0xd0 && nextMarker <= 0xd7)) {
            offset = mPos + 1;
            continue;
          }
          // 回退到该真实标记的 FF 起始处交由外层循环处理
          offset = mPos - 1;
          break;
        }
      }
    }
    return null;
  }

  // 3) WebP：校验 RIFF 总长度精确匹配文件大小并逐块校验图像流块
  if (
    buffer.length >= 20 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    const riffSize = buffer.readUInt32LE(4);
    if (riffSize < 12 || riffSize + 8 !== buffer.length) return null;
    let offset = 12;
    let seenImageChunk = false;
    while (offset < buffer.length) {
      if (offset + 8 > buffer.length) return null;
      const tag = buffer.subarray(offset, offset + 4).toString('ascii');
      const size = buffer.readUInt32LE(offset + 4);
      const paddedEnd = offset + 8 + size + (size & 1);
      if (offset + 8 + size > buffer.length) return null;
      if (tag === 'VP8 ' || tag === 'VP8L' || tag === 'VP8X') seenImageChunk = true;
      offset = Math.min(buffer.length, paddedEnd);
    }
    return seenImageChunk ? 'webp' : null;
  }

  return null;
}

module.exports = { detectCompleteImageFormat };
