(function () {
  const canvas = document.getElementById('cache-chart') as HTMLCanvasElement | null;
  if (canvas && window.Chart && window.CACHE_CHART_DATA) {
    const ctx = canvas.getContext('2d');
    if (ctx) {
      const isLight = document.documentElement.getAttribute('data-theme') === 'light';
      const gridColor = isLight ? '#d0d5dc' : '#2b3036';
      const textColor = isLight ? '#5c6570' : '#8e96a0';
      const chartData = window.CACHE_CHART_DATA;
      const labels = Object.keys(chartData);
      const valuesMb = labels.map((k) => Math.round((chartData[k] / 1048576) * 10) / 10);

      new window.Chart(ctx, {
        type: 'bar',
        data: {
          labels,
          datasets: [
            {
              label: 'Cleanable Size (MB)',
              data: valuesMb,
              backgroundColor: ['#6ca67c', '#c49a4a', '#c96a6a'],
              borderWidth: 1,
              borderColor: gridColor
            }
          ]
        },
        options: {
          indexAxis: 'y',
          responsive: true,
          maintainAspectRatio: false,
          animation: false,
          plugins: {
            legend: { display: false },
            tooltip: {
              callbacks: {
                label: (tooltipCtx: { raw: number }) => `${tooltipCtx.raw} MB`
              }
            }
          },
          scales: {
            x: {
              beginAtZero: true,
              grid: { color: gridColor },
              ticks: { color: textColor, font: { family: 'Consolas, monospace', size: 11 } }
            },
            y: {
              grid: { display: false },
              ticks: { color: textColor, font: { family: 'Segoe UI, sans-serif', size: 12 } }
            }
          }
        }
      });
    }
  }

  const skipCb = document.getElementById('skip-24h-toggle') as HTMLInputElement | null;
  if (skipCb) {
    skipCb.addEventListener('change', async () => {
      try {
        await window.apiPost('/api/settings/skip-recent', { enabled: skipCb.checked });
        location.reload();
      } catch (err) {
        window.showToast(err instanceof Error ? err.message : String(err), 'red');
      }
    });
  }

  const selAll = document.getElementById('cache-select-all') as HTMLInputElement | null;
  if (selAll) {
    selAll.addEventListener('change', () => {
      document.querySelectorAll<HTMLInputElement>('.cache-row-cb').forEach((cb) => {
        cb.checked = selAll.checked;
      });
    });
  }

  const previewBtn = document.getElementById('cache-preview-clean');
  if (previewBtn) {
    previewBtn.addEventListener('click', () => {
      const ids = Array.from(document.querySelectorAll<HTMLInputElement>('.cache-row-cb:checked')).map(
        (cb) => cb.value
      );
      if (!ids.length) {
        window.showToast('Select at least one cache folder first.', 'amber');
        return;
      }
      const skip24 = skipCb ? skipCb.checked : true;
      void window.openActionPreview({
        title: `Preview Cache Cleanup (${ids.length} selected)`,
        section: 'cache',
        action: 'clean',
        target: ids.join(', '),
        payload: { ids, skipRecent24h: skip24 }
      });
    });
  }
})();
