import { getOwner } from "../lib/auth";
import { mcpResourceUrl, setupStatus, whoopRedirectUri } from "../lib/config";
import { CopyField } from "./copy-field";

export const dynamic = "force-dynamic";

function Item({ done, children }: { done: boolean; children: React.ReactNode }) {
  return (
    <li>
      <span className={`dot ${done ? "ok" : "todo"}`}>{done ? "✓" : ""}</span>
      <div>{children}</div>
    </li>
  );
}

export default async function Home() {
  const setup = setupStatus();
  const keys = setup.whoopClientId && setup.whoopClientSecret;
  let dbOk = false;
  let connected = false;
  let dbError: string | null = null;
  if (setup.database) {
    try {
      connected = Boolean(await getOwner());
      dbOk = true;
    } catch (err) {
      dbError = (err as Error).message;
    }
  }

  return (
    <main>
      <header className="top">
        <h1>Health Hub</h1>
        <a className="btn quiet" href="/settings">
          Settings
        </a>
      </header>
      <p className="muted">Your WHOOP, Strong and FitBee data, connected to Claude.</p>

      <section className="card">
        <h2>Setup</h2>
        <ul className="checklist">
          <Item done={Boolean(keys)}>
            <strong>WHOOP keys added in Vercel</strong>
            {!keys && (
              <p className="muted">
                Vercel → this project → Settings → Environment Variables: add <code>WHOOP_CLIENT_ID</code> and{" "}
                <code>WHOOP_CLIENT_SECRET</code>, then redeploy.
              </p>
            )}
          </Item>
          <Item done={dbOk}>
            <strong>Database connected</strong>
            {!dbOk && (
              <p className="muted">
                {dbError ?? "Vercel → this project → Storage → Create Database → Neon, connect it to this project, then redeploy."}
              </p>
            )}
          </Item>
          <Item done={connected}>
            <strong>WHOOP redirect URL set and signed in</strong>
            <p className="muted">In WHOOP&apos;s developer dashboard, set your app&apos;s Redirect URL to:</p>
            <CopyField label="WHOOP redirect URL" value={whoopRedirectUri()} />
            {!connected && keys && dbOk && (
              <a className="btn" href="/login">
                Sign in with WHOOP
              </a>
            )}
          </Item>
          <Item done={false}>
            <strong>Add it to Claude</strong>
            <p className="muted">
              Claude → Settings → Connectors → Add custom connector. Name it Health Hub and paste this URL, then sign in with WHOOP when asked.
            </p>
            <CopyField label="Claude connector URL" value={mcpResourceUrl()} />
          </Item>
        </ul>
      </section>
    </main>
  );
}
