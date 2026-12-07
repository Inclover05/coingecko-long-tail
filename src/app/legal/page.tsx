import Link from 'next/link';
import { notFound } from 'next/navigation';
import { agreementConfig } from '../../lib/server/agreement';

export const dynamic = 'force-dynamic';

export default function LegalPage() {
  const agreement = agreementConfig();
  if (!agreement || agreement.status !== 'ready') notFound();

  return <div className="exit-app"><main className="welcome legal-content">
    <Link href="/">Back to ExitDepth</Link>
    <h1>Terms and privacy</h1>
    <p>{agreement.operator} operates ExitDepth. For terms or privacy questions, contact <a href={'mailto:' + agreement.email}>{agreement.email}</a>.</p>
    <section id="terms">
      <h2>Terms of Use</h2>
      <p>By selecting “Agree and start analysis,” you agree to these terms with {agreement.operator}. You may use ExitDepth for lawful, read-only market research.</p>
      <p>The CoinGecko API, its documentation, data and branding belong to CoinGecko or its licensors. The operator takes full responsibility and liability for offering the API through ExitDepth and for all disclosures, warnings and limitations presented here. CoinGecko does not operate or endorse ExitDepth.</p>
      <p>When using CoinGecko information, follow the applicable restrictions of the <a href="https://www.coingecko.com/en/api_terms">CoinGecko API Terms</a>. Keep attribution, respect access limits, and do not extract at scale, redistribute data or API access, remove attribution, or interfere with the service. Stop using and delete retained data when permission ends, subject to applicable law.</p>
      <p>ExitDepth provides general research information. It does not provide investment advice or execute transactions. Crypto assets can be volatile and illiquid. Indexed information can be incomplete. Quotes expire and simulations depend on stated assumptions. You are responsible for your financial decisions.</p>
      <p>To the fullest extent permitted by law, CoinGecko disclaims all warranties and liability for use of its API, data or any part of the integration, including data accuracy and availability, financial decisions, losses and outcomes. Mandatory consumer rights apply.</p>
    </section>
    <section id="privacy">
      <h2>Privacy Policy</h2>
      <p>We process your chosen token, pool and position size to look up market data, verify accounts and estimate proceeds. No account, wallet details or private keys are requested.</p>
      <p>Vercel receives connection metadata such as your IP address, path and request time to host and protect the service. ExitDepth uses a keyed pseudonymous identifier and short-lived Upstash Redis counters to limit requests. Temporary market caches expire within their defined windows. Application logs contain opaque request IDs, route names, timings and provider counts. Hosting access logs follow platform retention settings.</p>
      <p>A first-party session cookie remembers the version of these terms you accepted. It is used for access to analysis. There is no advertising or tracking profile. Clearing your cookies removes this marker.</p>
      <p>Our server sends asset and pool identifiers to CoinGecko and Solana RPC, and sends the selected mint and quote amount to Jupiter. Service providers may process information outside your country. External links follow each destination’s privacy policy. We apply legally required safeguards and retain any contact correspondence or security records only as needed to respond, protect the service or meet legal obligations.</p>
      <p>Contact us to request access, correction or deletion, or exercise other applicable privacy rights. We promptly delete identifiable user information collected through the integration on verified request, subject to lawful retention. You can also contact the applicable privacy authority. We display material changes here and request renewed agreement when necessary.</p>
    </section>
  </main></div>;
}
