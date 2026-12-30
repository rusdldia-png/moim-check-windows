'use strict';

const zlib = require('node:zlib');

const WEEKDAYS_KO = ['일', '월', '화', '수', '목', '금', '토'];

/**
 * Strip illegal XML 1.0 control characters and neutralize Excel formula injection.
 * Any text starting with =, +, -, @ (even after leading whitespace) or tab/CR/LF
 * is prefixed with a single quote so spreadsheet apps never evaluate it as a formula.
 */
function sanitizeCellText(value) {
  if (value === null || value === undefined) return '';
  const cleaned = String(value).replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');
  if (/^[\t\r\n]/.test(cleaned) || /^\s*[=+\-@]/.test(cleaned)) {
    return `'${cleaned}`;
  }
  return cleaned;
}

function xmlEscape(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function colToLetter(colNum) {
  let n = colNum;
  let result = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    result = String.fromCharCode(65 + rem) + result;
    n = Math.floor((n - 1) / 26);
  }
  return result;
}

function displayWidth(str) {
  let w = 0;
  for (const ch of String(str)) {
    if (ch === '\n') continue;
    w += ch.charCodeAt(0) > 0x7f ? 2 : 1;
  }
  return w;
}

function formatEventHeader(ev) {
  const parts = String(ev.date || '').split('-').map(Number);
  let dateLabel = String(ev.date || '');
  if (parts.length === 3 && !parts.some(Number.isNaN)) {
    const [y, m, d] = parts;
    const wd = WEEKDAYS_KO[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
    dateLabel = `${m}/${d}(${wd})`;
  }
  const timePart = ev.time ? ` ${ev.time}` : '';
  const titlePart = ev.title ? `\n${ev.title}` : '';
  return `${dateLabel}${timePart}${titlePart}`;
}

function inlineStrCell(ref, text, styleIndex) {
  const safe = xmlEscape(sanitizeCellText(text));
  return `<c r="${ref}" t="inlineStr" s="${styleIndex}"><is><t xml:space="preserve">${safe}</t></is></c>`;
}

function numberCell(ref, num, styleIndex) {
  const n = Number.isFinite(num) ? num : 0;
  return `<c r="${ref}" s="${styleIndex}"><v>${n}</v></c>`;
}

function toDosDateTime(date) {
  const year = Math.max(1980, Math.min(2107, date.getFullYear()));
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const hours = date.getHours();
  const minutes = date.getMinutes();
  const seconds = Math.floor(date.getSeconds() / 2);
  const dosTime = (hours << 11) | (minutes << 5) | seconds;
  const dosDate = ((year - 1980) << 9) | (month << 5) | day;
  return { dosTime, dosDate };
}

/**
 * Create a standard uncompressed (STORE, method 0) ZIP archive using built-in zlib.crc32.
 * @param {Array<{name: string, data: Buffer|string}>} files
 * @returns {Buffer}
 */
function createZipStore(files) {
  const now = new Date();
  const { dosTime, dosDate } = toDosDateTime(now);
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const file of files) {
    const nameBuf = Buffer.from(file.name, 'utf8');
    const dataBuf = Buffer.isBuffer(file.data) ? file.data : Buffer.from(String(file.data), 'utf8');
    const crc = zlib.crc32(dataBuf) >>> 0;
    const size = dataBuf.length;

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);        // version needed: 2.0
    localHeader.writeUInt16LE(0x0800, 6);    // UTF-8 filename flag
    localHeader.writeUInt16LE(0, 8);         // compression: STORE
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(size, 18);
    localHeader.writeUInt32LE(size, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, dataBuf);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);      // version made by
    centralHeader.writeUInt16LE(20, 6);      // version needed
    centralHeader.writeUInt16LE(0x0800, 8);  // UTF-8 filename flag
    centralHeader.writeUInt16LE(0, 10);      // compression: STORE
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(size, 20);
    centralHeader.writeUInt32LE(size, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);      // extra len
    centralHeader.writeUInt16LE(0, 32);      // comment len
    centralHeader.writeUInt16LE(0, 34);      // disk start
    centralHeader.writeUInt16LE(0, 36);      // internal attrs
    centralHeader.writeUInt32LE(0, 38);      // external attrs
    centralHeader.writeUInt32LE(offset, 42); // local header offset

    centralParts.push(centralHeader, nameBuf);
    offset += 30 + nameBuf.length + size;
  }

  const centralDirBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralDirBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDirBuf, eocd]);
}

function buildStylesXml() {
  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
    '  <fonts count="6">',
    '    <font><sz val="10"/><color rgb="FF162626"/><name val="Malgun Gothic"/></font>',
    '    <font><b/><sz val="14"/><color rgb="FF0F5C5C"/><name val="Malgun Gothic"/></font>',
    '    <font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Malgun Gothic"/></font>',
    '    <font><b/><sz val="10"/><color rgb="FF0F5C5C"/><name val="Malgun Gothic"/></font>',
    '    <font><b/><sz val="10"/><color rgb="FFB91C1C"/><name val="Malgun Gothic"/></font>',
    '    <font><sz val="10"/><color rgb="FF526666"/><name val="Malgun Gothic"/></font>',
    '  </fonts>',
    '  <fills count="6">',
    '    <fill><patternFill patternType="none"/></fill>',
    '    <fill><patternFill patternType="gray125"/></fill>',
    '    <fill><patternFill patternType="solid"><fgColor rgb="FF0F5C5C"/><bgColor indexed="64"/></patternFill></fill>',
    '    <fill><patternFill patternType="solid"><fgColor rgb="FFE6F3F3"/><bgColor indexed="64"/></patternFill></fill>',
    '    <fill><patternFill patternType="solid"><fgColor rgb="FFFEF2F2"/><bgColor indexed="64"/></patternFill></fill>',
    '    <fill><patternFill patternType="solid"><fgColor rgb="FFF3F4F6"/><bgColor indexed="64"/></patternFill></fill>',
    '  </fills>',
    '  <borders count="2">',
    '    <border><left/><right/><top/><bottom/><diagonal/></border>',
    '    <border>',
    '      <left style="thin"><color rgb="FFCBD5E1"/></left>',
    '      <right style="thin"><color rgb="FFCBD5E1"/></right>',
    '      <top style="thin"><color rgb="FFCBD5E1"/></top>',
    '      <bottom style="thin"><color rgb="FFCBD5E1"/></bottom>',
    '      <diagonal/>',
    '    </border>',
    '  </borders>',
    '  <cellStyleXfs count="1">',
    '    <xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>',
    '  </cellStyleXfs>',
    '  <cellXfs count="11">',
    '    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>',
    '    <xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>',
    '    <xf numFmtId="0" fontId="5" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>',
    '    <xf numFmtId="0" fontId="2" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>',
    '    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>',
    '    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>',
    '    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>',
    '    <xf numFmtId="0" fontId="3" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>',
    '    <xf numFmtId="0" fontId="4" fillId="4" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>',
    '    <xf numFmtId="0" fontId="5" fillId="5" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>',
    '    <xf numFmtId="0" fontId="3" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>',
    '  </cellXfs>',
    '  <cellStyles count="1">',
    '    <cellStyle name="Normal" xfId="0" builtinId="0"/>',
    '  </cellStyles>',
    '</styleSheet>',
  ].join('\n');
}

/**
 * Build an OOXML .xlsx Buffer for monthly attendance.
 * Rules:
 * - Only events in `month` (YYYY-MM).
 * - Members who joined after `month` are excluded from aggregation (이전달 집계 제외).
 * - Members who joined in `month` receive grace status when below goal (가입월 유예).
 * - Inactive members are included only if they have marks in `month`, marked as 비활성.
 * - Goal is based on monthly count of 'P' (출석) marks.
 */
function buildAttendanceWorkbook({ club, goal, month, members, events }) {
  const safeClub = club && String(club).trim() ? String(club).trim() : '모임체크';
  const goalNum = Number.isInteger(goal) && goal >= 1 ? goal : 2;
  const monthStr = String(month || '');
  const [yearPart, monthPart] = monthStr.split('-');
  const monthTitle = yearPart && monthPart
    ? `${safeClub} ${Number(yearPart)}년 ${Number(monthPart)}월 출석부`
    : `${safeClub} 출석부`;

  const monthEvents = Array.isArray(events) ? events : [];
  const allMembers = Array.isArray(members) ? members : [];

  const memberHasMarkInMonth = (memberId) => {
    const key = String(memberId);
    return monthEvents.some((ev) => ev.marks && Object.prototype.hasOwnProperty.call(ev.marks, key));
  };

  // Exclude members who had not joined yet in `month` (이전달 집계 제외).
  // Also exclude inactive members who have no recorded attendance in `month`.
  const targetMembers = allMembers.filter((m) => {
    const joinMonth = String(m.joined || '').slice(0, 7);
    if (joinMonth && monthStr && joinMonth > monthStr) {
      return false;
    }
    if (!m.active && !memberHasMarkInMonth(m.id)) {
      return false;
    }
    return true;
  });

  const totalCols = 5 + monthEvents.length;
  const lastColLetter = colToLetter(totalCols);

  const eventPresentCounts = new Array(monthEvents.length).fill(0);
  let totalPresentAll = 0;
  let metCount = 0;
  let shortCount = 0;
  let graceCount = 0;

  const colWidths = new Array(totalCols).fill(10);
  colWidths[0] = 7;   // 번호
  colWidths[1] = 14;  // 이름
  colWidths[2] = 13;  // 가입일
  colWidths[totalCols - 2] = 11; // 출석 횟수
  colWidths[totalCols - 1] = 14; // 기준 상태

  const rowsXml = [];

  // Row 1: Title
  rowsXml.push(
    `    <row r="1" ht="28" customHeight="1">${inlineStrCell('A1', monthTitle, 1)}</row>`
  );

  // Row 2: Subtitle / criteria explanation
  const subtitle = `월 출석 기준: ${goalNum}회 (가입월 유예, 이전달 집계 제외) · 표기: 출석 / 불참 / 제외 / ·(미기록)`;
  rowsXml.push(
    `    <row r="2" ht="20" customHeight="1">${inlineStrCell('A2', subtitle, 2)}</row>`
  );

  // Row 3: Spacer
  rowsXml.push('    <row r="3" ht="10" customHeight="1"/>');

  // Row 4: Table headers
  const headerCells = [
    inlineStrCell('A4', '번호', 3),
    inlineStrCell('B4', '이름', 3),
    inlineStrCell('C4', '가입일', 3),
  ];
  monthEvents.forEach((ev, idx) => {
    const colIdx = 4 + idx;
    const label = formatEventHeader(ev);
    const lines = label.split('\n');
    const maxLineW = Math.max(...lines.map(displayWidth), 8);
    colWidths[colIdx - 1] = Math.min(24, Math.max(12, maxLineW + 3));
    headerCells.push(inlineStrCell(`${colToLetter(colIdx)}4`, label, 3));
  });
  headerCells.push(inlineStrCell(`${colToLetter(totalCols - 1)}4`, '출석 횟수', 3));
  headerCells.push(inlineStrCell(`${colToLetter(totalCols)}4`, '기준 상태', 3));
  rowsXml.push(`    <row r="4" ht="34" customHeight="1">${headerCells.join('')}</row>`);

  // Member rows
  let rowNum = 5;
  targetMembers.forEach((m, index) => {
    const mKey = String(m.id);
    const joinMonth = String(m.joined || '').slice(0, 7);
    const nameWidth = displayWidth(sanitizeCellText(m.name || ''));
    if (nameWidth + 4 > colWidths[1]) {
      colWidths[1] = Math.min(28, nameWidth + 4);
    }

    const cells = [
      numberCell(`A${rowNum}`, index + 1, 6),
      inlineStrCell(`B${rowNum}`, m.name || '', 4),
      inlineStrCell(`C${rowNum}`, m.joined || '', 5),
    ];

    let attended = 0;
    monthEvents.forEach((ev, idx) => {
      const colLetter = colToLetter(4 + idx);
      const status = ev.marks ? ev.marks[mKey] : undefined;
      if (status === 'P') {
        attended += 1;
        eventPresentCounts[idx] += 1;
        cells.push(inlineStrCell(`${colLetter}${rowNum}`, '출석', 7));
      } else if (status === 'A') {
        cells.push(inlineStrCell(`${colLetter}${rowNum}`, '불참', 8));
      } else if (status === 'X') {
        cells.push(inlineStrCell(`${colLetter}${rowNum}`, '제외', 9));
      } else {
        cells.push(inlineStrCell(`${colLetter}${rowNum}`, '·', 5));
      }
    });

    totalPresentAll += attended;
    cells.push(numberCell(`${colToLetter(totalCols - 1)}${rowNum}`, attended, 6));

    let statusLabel;
    let statusStyle;
    if (!m.active) {
      statusLabel = '비활성';
      statusStyle = 9;
    } else if (attended >= goalNum) {
      statusLabel = '충족';
      statusStyle = 7;
      metCount += 1;
    } else if (joinMonth === monthStr) {
      statusLabel = '가입월 유예';
      statusStyle = 9;
      graceCount += 1;
    } else if (monthEvents.length === 0) {
      statusLabel = '모임 없음';
      statusStyle = 9;
    } else {
      statusLabel = '미달';
      statusStyle = 8;
      shortCount += 1;
    }

    cells.push(inlineStrCell(`${colToLetter(totalCols)}${rowNum}`, statusLabel, statusStyle));
    rowsXml.push(`    <row r="${rowNum}" ht="22" customHeight="1">${cells.join('')}</row>`);
    rowNum += 1;
  });

  // Summary row
  const summaryCells = [
    inlineStrCell(`A${rowNum}`, '합계', 10),
    inlineStrCell(`B${rowNum}`, `총 ${targetMembers.length}명`, 10),
    inlineStrCell(`C${rowNum}`, `충족 ${metCount} · 미달 ${shortCount} · 유예 ${graceCount}`, 10),
  ];
  const summaryTextW = displayWidth(`충족 ${metCount} · 미달 ${shortCount} · 유예 ${graceCount}`);
  colWidths[2] = Math.min(28, Math.max(colWidths[2], summaryTextW + 3));

  monthEvents.forEach((_, idx) => {
    const colLetter = colToLetter(4 + idx);
    summaryCells.push(numberCell(`${colLetter}${rowNum}`, eventPresentCounts[idx], 10));
  });
  summaryCells.push(numberCell(`${colToLetter(totalCols - 1)}${rowNum}`, totalPresentAll, 10));
  summaryCells.push(inlineStrCell(`${colToLetter(totalCols)}${rowNum}`, `기준 ${goalNum}회`, 10));
  rowsXml.push(`    <row r="${rowNum}" ht="24" customHeight="1">${summaryCells.join('')}</row>`);

  const colsXml = colWidths
    .map((w, idx) => `    <col min="${idx + 1}" max="${idx + 1}" width="${w}" customWidth="1"/>`)
    .join('\n');

  const sheetXml = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
    `  <dimension ref="A1:${lastColLetter}${rowNum}"/>`,
    '  <sheetViews><sheetView tabSelected="1" workbookViewId="0"/></sheetViews>',
    '  <sheetFormatPr defaultRowHeight="20"/>',
    '  <cols>',
    colsXml,
    '  </cols>',
    '  <sheetData>',
    ...rowsXml,
    '  </sheetData>',
    '  <mergeCells count="2">',
    `    <mergeCell ref="A1:${lastColLetter}1"/>`,
    `    <mergeCell ref="A2:${lastColLetter}2"/>`,
    '  </mergeCells>',
    '</worksheet>',
  ].join('\n');

  const rawSheetName = monthStr ? `${monthStr} 출석부` : '출석부';
  const safeSheetName = xmlEscape(rawSheetName.replace(/[:\\/?*\[\]]/g, '').slice(0, 31) || '출석부');

  const contentTypesXml = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
    '  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
    '  <Default Extension="xml" ContentType="application/xml"/>',
    '  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
    '  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>',
    '  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>',
    '</Types>',
  ].join('\n');

  const rootRelsXml = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
    '  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>',
    '</Relationships>',
  ].join('\n');

  const workbookXml = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">',
    '  <sheets>',
    `    <sheet name="${safeSheetName}" sheetId="1" r:id="rId1"/>`,
    '  </sheets>',
    '</workbook>',
  ].join('\n');

  const workbookRelsXml = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
    '  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>',
    '  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>',
    '</Relationships>',
  ].join('\n');

  const stylesXml = buildStylesXml();

  return createZipStore([
    { name: '[Content_Types].xml', data: contentTypesXml },
    { name: '_rels/.rels', data: rootRelsXml },
    { name: 'xl/workbook.xml', data: workbookXml },
    { name: 'xl/_rels/workbook.xml.rels', data: workbookRelsXml },
    { name: 'xl/styles.xml', data: stylesXml },
    { name: 'xl/worksheets/sheet1.xml', data: sheetXml },
  ]);
}

module.exports = {
  buildAttendanceWorkbook,
  sanitizeCellText,
  createZipStore,
};
