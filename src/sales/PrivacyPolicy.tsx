import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { Package } from 'lucide-react';
import Footer from './components/Footer';

// Public privacy policy (/privacy). Written for the TikTok Shop app listing and
// security review, so every statement here must stay TRUE: if the TikTok data
// flow changes (docs/tiktok/DATA_FLOW.md), update this page in the same commit.
const UPDATED = '12 December 2026';
const CONTACT = 'aithitechsolution@gmail.com';

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mt-8">
      <h2 className="text-lg font-semibold text-po-ink">{title}</h2>
      <div className="mt-2 space-y-3 text-sm leading-relaxed text-po-ink-soft">{children}</div>
    </section>
  );
}

export default function PrivacyPolicy() {
  useEffect(() => {
    document.title = 'Privacy Policy — PeningOrder';
  }, []);

  return (
    <div className="flex min-h-screen flex-col bg-white">
      <header className="border-b border-po-border bg-white">
        <div className="mx-auto flex h-16 max-w-3xl items-center px-4 sm:px-6">
          <Link to="/" className="flex items-center gap-2">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-po-blue">
              <Package className="h-5 w-5 text-white" strokeWidth={2.5} />
            </span>
            <span className="text-lg font-bold tracking-tight text-po-ink">Pening<span className="text-po-blue">Order</span></span>
          </Link>
        </div>
      </header>

      <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-10 sm:px-6">
        <h1 className="text-2xl font-bold text-po-ink">Privacy Policy</h1>
        <p className="mt-1 text-xs text-po-ink-muted">Last updated: {UPDATED}</p>

        <Section title="1. Who we are">
          <p>
            PeningOrder (www.peningorder.com) is an order-management web application for online sellers in Malaysia.
            The PeningOrder TikTok Shop app is published by NAIMLEGACY MARKETING SDN. BHD. (202101038274) in
            partnership with AITHI CLOUD TECH SOLUTION ("we", "us").
          </p>
        </Section>

        <Section title="2. Our role">
          <p>
            When a seller (our customer) connects a TikTok Shop to PeningOrder, we process that shop's TikTok buyer
            data on behalf of the seller, only to fulfil that seller's own orders. We act as the seller's data
            processor; we do not use buyer data for our own purposes.
          </p>
        </Section>

        <Section title="3. Data we process">
          <ul className="list-disc space-y-1 pl-5">
            <li><strong>Seller account data:</strong> name, email, phone number and business details given at sign-up, used to run the account and billing.</li>
            <li>
              <strong>TikTok Shop order data</strong> (through the TikTok Shop Open API, with the seller's authorization):
              order ID, order status, products, quantities and amounts, shipping and tracking details, the buyer's
              anonymous TikTok user ID, and the recipient's name, phone number and delivery address.
            </li>
            <li><strong>Authorization tokens</strong> issued by TikTok Shop for the connected shop.</li>
          </ul>
        </Section>

        <Section title="4. How we use TikTok buyer data">
          <p>
            Only to process and fulfil the order it belongs to: preparing and dispatching the parcel and handling
            after-sales for that order. Shipping labels are printed in TikTok Seller Center, not in PeningOrder.
          </p>
          <p>
            We do <strong>not</strong> use it for marketing or profiling, we do not build customer lists from it, and we
            do not contact buyers outside TikTok Shop channels (no WhatsApp, SMS, calls or email). We do not sell, rent
            or share it with any third party.
          </p>
        </Section>

        <Section title="5. Security">
          <ul className="list-disc space-y-1 pl-5">
            <li>The recipient's name, phone number and address are encrypted with AES-256-GCM before they are stored. The encryption key is kept separately from the database.</li>
            <li>TikTok Shop access tokens are stored in an encrypted secrets vault.</li>
            <li>All data travels over HTTPS (TLS).</li>
            <li>Only the seller's owner, admins and logistics staff can reveal a recipient's details, and only while the order is still active. Each reveal is logged without the personal data itself.</li>
            <li>Every seller's data is isolated from other sellers by database row-level security.</li>
          </ul>
        </Section>

        <Section title="6. Retention and deletion">
          <p>
            TikTok buyer personal data (name, phone number, address) is deleted automatically once the order is
            completed or cancelled, no return or after-sales case is open, and 15 days have passed.
          </p>
          <p>
            After that we keep only non-personal order records (order ID, products, amounts, state and city, anonymous
            buyer ID) for the seller's sales and accounting reports. When a seller disconnects the shop or deauthorizes
            the app, we delete its TikTok tokens and stop syncing its orders.
          </p>
        </Section>

        <Section title="7. Where data is stored">
          <p>
            Our database is hosted by Supabase in the Singapore region (AWS ap-southeast-1). The web application is
            served by Vercel, which does not store order data. Subscription payments are processed by CHIP; we do not
            store card details. These providers act only on our instructions.
          </p>
        </Section>

        <Section title="8. Your rights (PDPA 2010)">
          <p>
            Under Malaysia's Personal Data Protection Act 2010 you may request access to, or correction of, your
            personal data, or withdraw your consent, by emailing <a className="text-po-blue underline" href={`mailto:${CONTACT}`}>{CONTACT}</a>.
            We respond within 21 days. TikTok buyers may also contact the seller they ordered from.
          </p>
        </Section>

        <Section title="9. Contact">
          <p>
            Questions about this policy: <a className="text-po-blue underline" href={`mailto:${CONTACT}`}>{CONTACT}</a>.
          </p>
        </Section>

        <Section title="10. Changes">
          <p>We will post any change on this page and update the date above.</p>
        </Section>
      </main>

      <Footer />
    </div>
  );
}
