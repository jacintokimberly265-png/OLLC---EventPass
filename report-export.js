// report-export.js
//
// Shared formal Excel (.xlsx) report generator, used by every admin
// page's "Export" button (Payment History, Attendance, Registrations,
// Tickets, Venues). A plain CSV can't have colored headers, bold text,
// currency formatting, or a chart — those are limitations of the CSV
// format itself — so this switches every export to a real .xlsx
// workbook instead, built the same way (bold navy header row, borders,
// currency formatting, a small stats summary, and an optional embedded
// chart image) on every page for a consistent look.
//
// Produces a single sheet with:
//   1. A title + subtitle (report name, "Generated on ...")
//   2. A summary row of key stats (label on top, big bold value below)
//   3. An optional embedded chart image
//   4. A formatted data table (bold navy header, alternating row shading,
//      borders, currency/number/date formatting, auto-filter, frozen
//      header row)
//
// ExcelJS has no native chart-object API, so "a real chart in the sheet"
// is done by rendering a normal Chart.js chart to an offscreen canvas,
// exporting that canvas as a PNG, and embedding the PNG as an image in
// the worksheet via workbook.addImage()/sheet.addImage(). That's the
// only way to get an actual visual chart into a plain ExcelJS workbook.
//
// Requires these two libraries loaded via <script> tag BEFORE this
// file, on every page that calls exportFormalReport() (pages here load
// the vendored copies):
//   <script src="/vendor/exceljs/exceljs.min.js"></script>
//   <script src="/vendor/chartjs/chart.umd.js"></script>
// Both expose a global (window.ExcelJS, window.Chart). This file is
// itself a plain (non-module) script for the same reason — loaded
// before each page's own `type="module"` script, so that script can
// call window.exportFormalReport(...) directly.

(function () {
  const BRAND_NAVY = 'FF0C1374';
  const BRAND_NAVY_DARK = 'FF02030D';
  const HEADER_TEXT = 'FFFFFFFF';
  const SUMMARY_BG = 'FFEFF2FF';
  const ALT_ROW_BG = 'FFF7F8FC';
  const BORDER_COLOR = 'FFE2E4EE';
  const MUTED_TEXT = 'FF6B7280';

  function colLetter(n) {
    let s = '';
    while (n > 0) {
      const rem = (n - 1) % 26;
      s = String.fromCharCode(65 + rem) + s;
      n = Math.floor((n - 1) / 26);
    }
    return s;
  }

  function thinBorder() {
    return {
      top: { style: 'thin', color: { argb: BORDER_COLOR } },
      left: { style: 'thin', color: { argb: BORDER_COLOR } },
      bottom: { style: 'thin', color: { argb: BORDER_COLOR } },
      right: { style: 'thin', color: { argb: BORDER_COLOR } },
    };
  }

  function defaultChartColors(n) {
    const palette = ['#3b6bff', '#22c58b', '#f5b942', '#e0345c', '#8b5cf6', '#0c1374', '#4dc9f6', '#ff6b8a'];
    return Array.from({ length: n }, (_, i) => palette[i % palette.length]);
  }

  function renderChartToPng(chart) {
    return new Promise((resolve, reject) => {
      if (typeof Chart === 'undefined') {
        reject(new Error('Chart.js not loaded'));
        return;
      }

      const canvas = document.createElement('canvas');
      canvas.width = 760;
      canvas.height = 360;
      // Must be in the DOM for Chart.js to size/render correctly, but
      // kept fully off-screen so nothing visibly flashes on the page.
      canvas.style.position = 'fixed';
      canvas.style.left = '-9999px';
      canvas.style.top = '0';
      document.body.appendChild(canvas);

      // horizontal: true mirrors a page's own indexAxis:'y' bar chart (e.g.
      // "Revenue by Event") so the exported image matches what's on screen
      // instead of always rendering vertical bars.
      const isHorizontalBar = chart.type === 'bar' && chart.horizontal;
      const valueScaleKey = isHorizontalBar ? 'x' : 'y';

      let chartInstance;
      try {
        chartInstance = new Chart(canvas, {
          type: chart.type,
          data: {
            labels: chart.labels,
            datasets: [
              {
                label: chart.label || '',
                data: chart.data,
                backgroundColor: chart.colors || defaultChartColors(chart.data.length),
                borderColor: chart.type === 'line' ? '#3b6bff' : '#ffffff',
                borderWidth: chart.type === 'line' ? 2 : chart.type === 'pie' ? 2 : 0,
              },
            ],
          },
          options: {
            indexAxis: isHorizontalBar ? 'y' : 'x',
            responsive: false,
            animation: false,
            plugins: {
              legend: { display: chart.type === 'pie', position: 'right' },
              // If a page registered chartjs-plugin-datalabels globally, keep
              // it from stamping value labels onto the exported images.
              datalabels: { display: false },
              title: { display: !!chart.title, text: chart.title || '', font: { size: 14 } },
            },
            scales:
              chart.type === 'pie'
                ? undefined
                : {
                    [valueScaleKey]: { beginAtZero: true },
                  },
          },
        });
      } catch (err) {
        canvas.remove();
        reject(err);
        return;
      }

      // animation:false renders synchronously enough, but wait one frame
      // before reading the canvas out to be safe.
      requestAnimationFrame(() => {
        try {
          const dataUrl = canvas.toDataURL('image/png');
          chartInstance.destroy();
          canvas.remove();
          resolve(dataUrl.split(',')[1]); // strip the "data:image/png;base64," prefix
        } catch (err) {
          canvas.remove();
          reject(err);
        }
      });
    });
  }

  // ---------------------------------------------------------------------
  // MAIN
  // ---------------------------------------------------------------------
  async function exportFormalReport({ filename, title, subtitle, summary = [], columns, rows, chart = null, charts = null }) {
    if (typeof ExcelJS === 'undefined') {
      alert('Report library failed to load. Please check your connection and try again.');
      return;
    }

    if (!rows || rows.length === 0) {
      alert('Nothing to export for the current filters.');
      return;
    }

    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'OLLC EventPass';
    workbook.created = new Date();

    const sheet = workbook.addWorksheet('Report', { views: [{ showGridLines: false }] });

    const colCount = columns.length;
    columns.forEach((col, i) => {
      sheet.getColumn(i + 1).width = col.width || 18;
    });
    const lastCol = colLetter(colCount);

    let currentRow = 1;

    // ---- Title ----
    sheet.mergeCells(`A${currentRow}:${lastCol}${currentRow}`);
    const titleCell = sheet.getCell(`A${currentRow}`);
    titleCell.value = title;
    titleCell.font = { size: 16, bold: true, color: { argb: BRAND_NAVY_DARK } };
    titleCell.alignment = { vertical: 'middle' };
    sheet.getRow(currentRow).height = 28;
    currentRow++;

    // ---- Subtitle ----
    const generatedOn = `Generated ${new Date().toLocaleString('en-PH', { dateStyle: 'medium', timeStyle: 'short' })}`;
    sheet.mergeCells(`A${currentRow}:${lastCol}${currentRow}`);
    const subCell = sheet.getCell(`A${currentRow}`);
    subCell.value = subtitle ? `${subtitle} · ${generatedOn}` : generatedOn;
    subCell.font = { size: 10, italic: true, color: { argb: MUTED_TEXT } };
    currentRow += 2; // blank spacer row after

    // ---- Summary section ----
    if (summary.length) {
      const summaryStartRow = currentRow;
      summary.forEach((item, i) => {
        const cell = sheet.getCell(summaryStartRow, i + 1);
        cell.value = item.label;
        cell.font = { size: 9, bold: true, color: { argb: MUTED_TEXT } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: SUMMARY_BG } };
        cell.alignment = { horizontal: 'center' };
        cell.border = thinBorder();
      });
      currentRow++;

      summary.forEach((item, i) => {
        const cell = sheet.getCell(currentRow, i + 1);
        cell.value = item.value;
        cell.font = { size: 13, bold: true, color: { argb: BRAND_NAVY } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: SUMMARY_BG } };
        cell.alignment = { horizontal: 'center' };
        cell.border = thinBorder();
      });
      sheet.getRow(currentRow).height = 22;
      currentRow += 2; // spacer after summary
    }

    // ---- Chart(s) (optional, never blocks the rest of the export if one
    // fails — each is rendered/embedded independently, stacked vertically).
    // `charts` (plural, an array) is the current way to pass one or more;
    // `chart` (singular) still works for any existing caller that only
    // ever had one.
    const chartList = (charts && charts.length ? charts : chart ? [chart] : []).filter(Boolean);
    // Charts go on their OWN sheet ("Charts"), not beside the table. A single
    // Excel sheet has one scroll bar, so charts placed next to the table
    // scroll (and get clipped by the frozen header) along with the rows.
    // On a separate tab the table and the charts scroll independently.
    let chartSheet = null;
    let chartRow = 3; // 0-based row on the Charts sheet, below its title
    for (const c of chartList) {
      try {
        const imageBase64 = await renderChartToPng(c);
        const imageId = workbook.addImage({ base64: imageBase64, extension: 'png' });
        if (!chartSheet) {
          chartSheet = workbook.addWorksheet('Charts', { views: [{ showGridLines: false }] });
          const chartTitle = chartSheet.getCell('A1');
          chartTitle.value = `${title} — Charts`;
          chartTitle.font = { size: 16, bold: true, color: { argb: BRAND_NAVY_DARK } };
          chartSheet.getRow(1).height = 28;
        }
        chartSheet.addImage(imageId, {
          tl: { col: 0, row: chartRow },
          ext: { width: 480, height: 227 },
        });
        chartRow += 14; // next chart starts below this one
      } catch (err) {
        console.error('report-export: chart render failed, continuing without it', err);
      }
    }

    // ---- Table header ----
    const headerRow = sheet.getRow(currentRow);
    columns.forEach((col, i) => {
      const cell = headerRow.getCell(i + 1);
      cell.value = col.header;
      cell.font = { bold: true, color: { argb: HEADER_TEXT }, size: 10.5 };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND_NAVY } };
      cell.alignment = {
        vertical: 'middle',
        horizontal: col.format === 'currency' || col.format === 'number' || col.format === 'percent' ? 'right' : 'left',
      };
      cell.border = thinBorder();
    });
    headerRow.height = 22;
    const tableHeaderRowNum = currentRow;
    currentRow++;

    // ---- Table rows ----
    rows.forEach((rowData, rowIdx) => {
      const row = sheet.getRow(currentRow);
      columns.forEach((col, i) => {
        const cell = row.getCell(i + 1);
        const value = rowData[col.key];

        if (col.format === 'currency') {
          cell.value = Number(value) || 0;
          cell.numFmt = '₱#,##0.00';
          cell.alignment = { horizontal: 'right' };
        } else if (col.format === 'number') {
          cell.value = Number(value) || 0;
          cell.alignment = { horizontal: 'right' };
        } else if (col.format === 'percent') {
          // value is a fraction (0.45 = 45%); null/undefined shows a dash.
          if (value == null || value === '') {
            cell.value = '—';
          } else {
            cell.value = Number(value) || 0;
            cell.numFmt = '0%';
          }
          cell.alignment = { horizontal: 'right' };
        } else if (col.format === 'date' && (value instanceof Date || typeof value?.toDate === 'function')) {
          cell.value = value instanceof Date ? value : value.toDate();
          cell.numFmt = 'mmm d, yyyy h:mm AM/PM';
        } else {
          cell.value = value ?? '';
        }

        cell.font = { size: 10 };
        cell.border = thinBorder();
        if (rowIdx % 2 === 1) {
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: ALT_ROW_BG } };
        }
      });
      currentRow++;
    });

    sheet.autoFilter = {
      from: { row: tableHeaderRowNum, column: 1 },
      to: { row: tableHeaderRowNum, column: colCount },
    };
    sheet.views = [{ state: 'frozen', ySplit: tableHeaderRowNum, showGridLines: false }];

    const buffer = await workbook.xlsx.writeBuffer();
    const blob = new Blob([buffer], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename.endsWith('.xlsx') ? filename : `${filename}.xlsx`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  window.exportFormalReport = exportFormalReport;
})();