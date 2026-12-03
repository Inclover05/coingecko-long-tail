import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { expect, it } from 'vitest';

const requireInstalled = createRequire(import.meta.url);
const recharts = dirname(requireInstalled.resolve('recharts/package.json'));

it('maps numeric values to nonuniform x positions and breaks the path at a missing row', () => {
  // Verify the pinned chart release directly without shipping a demo chart.
  const { computeLinePoints } = requireInstalled(join(recharts, 'lib/cartesian/Line.js'));
  const { getPath } = requireInstalled(join(recharts, 'lib/shape/Curve.js'));
  const points = computeLinePoints({
    layout: 'horizontal',
    xAxis: { type: 'number', dataKey: 'size', scale: { map: (n: number) => n * 10 } },
    yAxis: { type: 'number', scale: { map: (n: number) => n } },
    xAxisTicks: [],
    yAxisTicks: [],
    bandSize: 0,
    dataKey: 'output',
    displayedData: [
      { size: 1, output: 3 }, { size: 2, output: 4 }, { size: 8, output: null },
      { size: 11, output: 5 }, { size: 15, output: 8 },
    ],
  });

  expect(points.map((point: { x: number }) => point.x)).toEqual([10, 20, 80, 110, 150]);
  expect(points[2].y).toBeNull();
  expect(getPath({ points, type: 'linear', connectNulls: false })).toBe('M10,3L20,4M110,5L150,8');
});
