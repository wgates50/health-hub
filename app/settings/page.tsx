import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { SESSION_COOKIE, getIngestKey, getOwner, sessionValid } from "../../lib/auth";
import { appUrl, mcpResourceUrl } from "../../lib/config";
import { listHealthMetrics, nutritionStatus } from "../../lib/nutrition";
import { strongStatus } from "../../lib/strong";
import { whoopConnectionInfo } from "../../lib/whoop";
import { CopyField } from "../copy-field";

export const dynamic = "force-dynamic";

const when = (value: string | Date | null | undefined) =>
  value ? new Date(value).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/London" }) : "never";

export default async function Settings({ searchParams }: { searchParams: Promise<{ ok?: string; error?: string }> }) {
  const jar = await cookies();
  if (!(await sessionValid(jar.get(SESSION_COOKIE)?.value))) redirect("/login");
  const { ok, error } = await searchParams;

  const [owner, key, whoop, strong, nutrition, metrics] = await Promise.all([
    getOwner(),
    getIngestKey(),
    whoopConnectionInfo(),
    strongStatus(),
    nutritionStatus(),
    listHealthMetrics(),
  ]);
  const base = appUrl();
  const lastHae = nutrition.last_imports.find((i: any) => i.source === "health_auto_export");
  const lastFitbee = nutrition.last_imports.find((i: any) => i.source === "fitbee_csv");

  return (
    <main>
      <header className="top">
        <h1>Settings</h1>
        <form method="post" action="/logout">
          <button className="btn quiet" type="submit">
            Sign out
          </button>
        </form>
      </header>
      <p className="muted">Signed in with WHOOP{owner?.first_name ? ` as ${owner.first_name}` : ""}.</p>

      {ok && <div className="banner ok">{ok}</div>}
      {error && <div className="banner error">{error}</div>}

      <section className="card">
        <h2>Data status</h2>
        <dl className="stats">
          <dt>WHOOP</dt>
          <dd>{whoop.connected ? `Connected · token refreshed ${when((whoop as any).last_refreshed)}` : "Not connected"}</dd>
          <dt>Strong</dt>
          <dd>
            {strong.sets
              ? `${strong.sessions} sessions (${strong.first_session} to ${strong.last_session}) · uploaded ${when(strong.last_upload)}`
              : "No upload yet"}
          </dd>
          <dt>FitBee</dt>
          <dd>
            {nutrition.days
              ? `${nutrition.days} days (${nutrition.first_day} to ${nutrition.last_day})`
              : "No data yet"}
            {lastHae && ` · Apple Health sync ${when(lastHae.received_at)}`}
            {lastFitbee && ` · CSV upload ${when(lastFitbee.received_at)}`}
          </dd>
          <dt>Apple Health</dt>
          <dd>{metrics.length ? metrics.map((m: any) => m.metric).join(", ") : "Nothing synced yet"}</dd>
        </dl>
      </section>

      <section className="card">
        <h2>Claude connector</h2>
        <p className="muted">Claude → Settings → Connectors → Add custom connector. Name: Health Hub. URL:</p>
        <CopyField label="Connector URL" value={mcpResourceUrl()} />
        <p className="muted">Claude then opens a sign-in page here; tap Continue with WHOOP. It works on your phone once it&apos;s added.</p>
      </section>

      <section className="card">
        <h2>Strong</h2>
        <form className="upload" method="post" action="/api/ingest/strong" encType="multipart/form-data">
          <input type="file" name="file" accept=".csv,text/csv" required />
          <button className="btn" type="submit">
            Upload CSV
          </button>
        </form>
        <p className="muted">In Strong: Settings → Export Strong Data. Each export has your full history, so just upload the latest one.</p>
        <details>
          <summary>Two-tap upload with an iPhone shortcut</summary>
          <ol className="steps">
            <li>Open Shortcuts, tap +, and name it <strong>Send to Health Hub</strong>.</li>
            <li>In its details, turn on Show in Share Sheet and set it to receive Files.</li>
            <li>
              Add <strong>Get Contents of URL</strong>. URL: the one below. Method: POST. Add a header named{" "}
              <code>Authorization</code> with the value below. Request Body: File, set to Shortcut Input.
            </li>
            <li>Add <strong>Show Notification</strong> with Contents of URL, so you see the result.</li>
            <li>After a session: Strong → Settings → Export Strong Data → Send to Health Hub.</li>
          </ol>
          <CopyField label="Strong upload URL" value={`${base}/api/ingest/strong`} />
          <CopyField label="Authorization header" value={`Bearer ${key}`} />
        </details>
      </section>

      <section className="card">
        <h2>FitBee</h2>
        <p className="muted">
          Automatic: FitBee writes to Apple Health, and Health Auto Export sends it here. Manual: upload FitBee&apos;s CSV or zip
          export below.
        </p>
        <form className="upload" method="post" action="/api/ingest/fitbee" encType="multipart/form-data">
          <input type="file" name="file" accept=".csv,.zip,text/csv,application/zip" required />
          <button className="btn" type="submit">
            Upload export
          </button>
        </form>
        <details>
          <summary>Automatic sync with Health Auto Export</summary>
          <ol className="steps">
            <li>In FitBee, make sure Apple Health sync is on.</li>
            <li>Install Health Auto Export and start Premium (the REST API automation needs it).</li>
            <li>Automations → New Automation → type <strong>REST API</strong>.</li>
            <li>URL: the one below. Headers: add <code>Authorization</code> with the value below.</li>
            <li>
              Data Type: Health Metrics. Pick Dietary Energy, Protein, Carbohydrates, Total Fat, Fiber, Sugar, Sodium, Water, plus
              Weight and Step Count if you like.
            </li>
            <li>Export Format: JSON. Summarize Data: on, grouped by Day. Date Range: Last 7 Days. Run it every hour.</li>
            <li>Add Health Auto Export&apos;s Automations widget to your home screen so it can run in the background.</li>
          </ol>
          <CopyField label="Health upload URL" value={`${base}/api/ingest/health`} />
          <CopyField label="Authorization header" value={`Bearer ${key}`} />
        </details>
      </section>

      <section className="card">
        <h2>Upload key</h2>
        <p className="muted">Used by the shortcut and Health Auto Export. Make a new one if it ever leaks.</p>
        <form method="post" action="/api/settings/rotate-key">
          <button className="btn quiet" type="submit">
            Make a new key
          </button>
        </form>
      </section>
    </main>
  );
}
