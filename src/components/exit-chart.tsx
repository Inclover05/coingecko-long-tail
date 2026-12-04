'use client';

import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';

export type ChartPoint = { size: number; quoted: number | null; reference: number | null };

function tick(value: number, currency = false) {
  return (currency ? '$' : '') + new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 }).format(value);
}

export function ExitChart({ points, usd }: { points: ChartPoint[]; usd: boolean }) {
  return <div className="chart" aria-hidden="true">
    <ResponsiveContainer height="100%" width="100%" minWidth={0}>
      <LineChart data={points} margin={{ top: 12, right: 12, bottom: 5, left: 0 }} accessibilityLayer={false}>
        <CartesianGrid vertical={false} stroke="var(--border)" />
        <XAxis type="number" dataKey="size" domain={['dataMin', 'dataMax']} tickFormatter={value => tick(value, usd)}
          tick={{ fill: 'var(--muted)', fontSize: 11 }} tickLine={false} axisLine={false} minTickGap={24} />
        <YAxis type="number" width={55} tickFormatter={value => tick(value, usd)}
          tick={{ fill: 'var(--muted)', fontSize: 11 }} tickLine={false} axisLine={false} />
        <Tooltip labelFormatter={value => tick(Number(value), usd)}
          formatter={(value, name) => name === 'Quoted USDC' ? tick(Number(value)) + ' USDC' : tick(Number(value), true)}
          contentStyle={{ background: 'var(--panel)', border: '1px solid var(--border)', borderRadius: 8 }} />
        {usd && <Line dataKey="reference" type="linear" name="Position value" stroke="var(--muted)" strokeDasharray="4 4"
          dot={false} isAnimationActive={false} connectNulls={false} />}
        <Line dataKey="quoted" type="linear" name="Quoted USDC" stroke="var(--accent)" strokeWidth={2.25}
          dot={{ r: 4, stroke: 'var(--panel)', fill: 'var(--accent)' }} isAnimationActive={false} connectNulls={false} />
      </LineChart>
    </ResponsiveContainer>
  </div>;
}
