'use client';

import { useState } from 'react';

export function AgreementButton({ version }: { version: string }) {
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  async function accept() {
    setPending(true);
    setFailed(false);
    try {
      const response = await fetch('/agree', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ accepted: true, version }),
      });
      if (!response.ok) throw new Error('Agreement unavailable');
      window.location.reload();
    } catch {
      setFailed(true);
      setPending(false);
    }
  }

  return <>
    <button className="primary" type="button" disabled={pending} onClick={accept}>Agree and start analysis</button>
    {failed && <p role="status">Could not save your agreement. Refresh and try again.</p>}
  </>;
}
