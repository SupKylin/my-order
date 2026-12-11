import JSZip from 'jszip';
import sharp from 'sharp';
import { createHash, randomUUID } from 'node:crypto';

async function cellImageXml(image, index, mediaCache) {
  const id = `ID_${index}_${randomUUID()}`;
  const relationshipId = `rId${index}`;
  const sourceHash = createHash('sha256').update(image.buffer).digest('hex');
  if (!mediaCache.has(sourceHash)) {
    mediaCache.set(
      sourceHash,
      (async () => {
        let buffer = image.buffer;
        let metadata = await sharp(buffer).metadata();
        const formats = {
          jpeg: { extension: 'jpg', contentType: 'image/jpeg' },
          png: { extension: 'png', contentType: 'image/png' },
          webp: { extension: 'webp', contentType: 'image/webp' },
          gif: { extension: 'gif', contentType: 'image/gif' },
        };
        let format = formats[metadata.format];
        if (metadata.format === 'webp' || !format) {
          buffer = await sharp(buffer).png().toBuffer();
          metadata = await sharp(buffer).metadata();
          format = formats.png;
        }
        return {
          buffer,
          metadata,
          extension: format.extension,
          contentType: format.contentType,
          mediaName: `wps-image-${createHash('sha256').update(buffer).digest('hex')}.${format.extension}`,
        };
      })(),
    );
  }
  const media = await mediaCache.get(sourceHash);
  const { metadata } = media;
  const { width = 96, height = 96 } = metadata;
  const displayScale = Math.min(240 / width, 180 / height, 1);
  const displayWidth = Math.max(1, Math.round(width * displayScale));
  const displayHeight = Math.max(1, Math.round(height * displayScale));
  return {
    relationshipId,
    imageId: id,
    ...media,
    xml: `<etc:cellImage><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="${index}" name="${id}"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="${relationshipId}"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill><xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${displayWidth * 9525}" cy="${displayHeight * 9525}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/><a:ln w="9525"><a:noFill/></a:ln></xdr:spPr></xdr:pic></etc:cellImage>`,
  };
}

/** Adds WPS DISPIMG in-cell image records to an ExcelJS workbook buffer. */
export async function addWpsCellImages(buffer, images) {
  if (!images.length) return buffer;
  const zip = await JSZip.loadAsync(buffer);
  const sheetPath = 'xl/worksheets/sheet1.xml';
  let sheet = await zip.file(sheetPath).async('string');
  const cellRecords = [];
  const mediaCache = new Map();
  const imageRecords = await Promise.all(
    images.map((image, index) => cellImageXml(image, index + 1, mediaCache)),
  );
  const recordsByAddress = new Map();
  for (let index = 0; index < images.length; index += 1) {
    const image = images[index];
    const record = imageRecords[index];
    const addr = `${columnName(image.column)}${image.row}`;
    recordsByAddress.set(addr, record);
    cellRecords.push(record);
  }
  sheet = sheet.replace(
    /<c\b([^>]*)(?:\/>|>([\s\S]*?)<\/c>)/g,
    (cell, attributes, content = '') => {
      const address = attributes.match(/\br="([A-Z]+\d+)"/)?.[1];
      const record = recordsByAddress.get(address);
      if (!record) return cell;
      recordsByAddress.delete(address);
      const style = attributes.match(/\bs="(\d+)"/)?.[1];
      const styleAttr = style ? ` s="${style}"` : '';
      return `<c r="${address}"${styleAttr} t="str"><f>_xlfn.DISPIMG("${record.imageId}",1)</f><v>=DISPIMG("${record.imageId}",1)</v></c>`;
    },
  );
  if (recordsByAddress.size)
    throw new Error(`无法定位商品图片单元格 ${recordsByAddress.keys().next().value}`);
  const mediaFiles = new Set();
  for (const record of cellRecords) {
    if (mediaFiles.has(record.mediaName)) continue;
    mediaFiles.add(record.mediaName);
    zip.file(`xl/media/${record.mediaName}`, record.buffer, { compression: 'STORE' });
  }
  zip.file(sheetPath, sheet);
  const drawing = cellRecords.map((record) => record.xml).join('');
  zip.file(
    'xl/cellimages.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><etc:cellImages xmlns:etc="http://www.wps.cn/officeDocument/2017/etCustomData" xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">${drawing}</etc:cellImages>`,
  );
  zip.file(
    'xl/_rels/cellimages.xml.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${cellRecords.map((record) => `<Relationship Id="${record.relationshipId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${record.mediaName}"/>`).join('')}</Relationships>`,
  );
  const contentTypes = await zip.file('[Content_Types].xml').async('string');
  const imageTypes = [...new Map(cellRecords.map((record) => [record.mediaName, record])).values()]
    .map(
      (record) =>
        `<Override PartName="/xl/media/${record.mediaName}" ContentType="${record.contentType}"/>`,
    )
    .join('');
  zip.file(
    '[Content_Types].xml',
    contentTypes.replace(
      '</Types>',
      `${imageTypes}<Override PartName="/xl/cellimages.xml" ContentType="application/vnd.wps-officedocument.cellimage+xml"/></Types>`,
    ),
  );
  const relsPath = 'xl/_rels/workbook.xml.rels';
  const rels = await zip.file(relsPath).async('string');
  const rid = `rId${Math.max(0, ...[...rels.matchAll(/\bId="rId(\d+)"/g)].map((m) => Number(m[1]))) + 1}`;
  zip.file(
    relsPath,
    rels.replace(
      '</Relationships>',
      `<Relationship Id="${rid}" Type="http://www.wps.cn/officeDocument/2020/cellImage" Target="cellimages.xml"/></Relationships>`,
    ),
  );
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

function columnName(number) {
  let result = '';
  while (number > 0) {
    const remainder = (number - 1) % 26;
    result = String.fromCharCode(65 + remainder) + result;
    number = Math.floor((number - 1) / 26);
  }
  return result;
}
