import { Card } from '../components/ui/card';

export default function Home() {
  return (
    <main className="mx-auto max-w-3xl px-6 py-16">
      <Card aria-labelledby="page-title">
        <h1 id="page-title" className="text-3xl font-semibold">Solana Exit Liquidity Intelligence</h1>
        <p className="mt-4 text-slate-300">M0 setup smoke check.</p>
        <a href="https://www.coingecko.com/en/api/" className="mt-4 inline-block text-emerald-300 underline">
          CoinGecko API
        </a>
      </Card>
    </main>
  );
}
