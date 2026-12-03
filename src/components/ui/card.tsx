import type { ComponentProps } from 'react';

// A native shadcn-style card primitive with no client runtime.
export function Card({ className, ...props }: ComponentProps<'section'>) {
  return <section className={['rounded-xl border border-slate-700 bg-slate-900 p-6', className].filter(Boolean).join(' ')} {...props} />;
}
