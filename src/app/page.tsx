import { cookies } from 'next/headers';
import Image from 'next/image';
import Link from 'next/link';
import { AgreementButton } from '../components/agreement-button';
import { ExitDepth } from '../components/exit-depth';
import { agreementAccepted, agreementConfig, agreementCookie } from '../lib/server/agreement';

export const dynamic = 'force-dynamic';

export default async function Home() {
  const agreement = agreementConfig();
  if (!agreement || agreementAccepted(agreement, (await cookies()).get(agreementCookie)?.value)) {
    return <ExitDepth showLegal={Boolean(agreement)} />;
  }
  return <div className="exit-app"><main className="welcome legal-content">
    <Image src="/exitdepth-lockup.png" width={122} height={32} alt="ExitDepth" unoptimized />
    <h1>See what you could receive when you sell</h1>
    <p>Compare your position’s reference value with quotes for different sale sizes and test how lower liquidity could change the result.</p>
    <p className="muted">Start with 2,500,000 LOAD to see an exit ladder, indexed market evidence and a Solana-verified pool simulation when available.</p>
    {agreement.status === 'ready' ? <div className="panel legal-panel">
      <p>Read the <Link href="/legal#terms">Terms of Use</Link> and <Link href="/legal#privacy">Privacy Policy</Link> before starting an analysis.</p>
      <AgreementButton version={agreement.version} />
    </div> : <p role="status">Analysis is temporarily unavailable.</p>}
  </main></div>;
}
