// The three small pages a person sees while connecting Claude or ChatGPT to this server.
// Better Auth runs the OAuth flow but doesn't ship pages, so we serve plain HTML.
//
// Each page is fixed text: nothing from the request is written into the HTML. The scripts
// read the address bar, call Better Auth's endpoints with fetch, and put any text they get
// back on the page with textContent (never innerHTML), so an app's name can't inject code.
//
// Better Auth signs the query it sends to these pages. Each script passes that query back
// as oauth_query, and Better Auth checks the signature, so nobody can forge or edit it.

function page(title: string, body: string, script: string): Response {
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
  body { font-family: system-ui, sans-serif; max-width: 26rem; margin: 3rem auto; padding: 0 1rem; color: #1f2933; }
  h1 { font-size: 1.4rem; }
  label { display: block; margin: .8rem 0 .2rem; }
  input { width: 100%; padding: .5rem; box-sizing: border-box; }
  button { margin-top: 1rem; padding: .6rem 1rem; cursor: pointer; }
  .secondary { background: none; border: none; color: #2563eb; padding: 0; }
  .error { color: #b91c1c; }
  .muted { color: #52606d; font-size: .9rem; }
  ul { padding-left: 1.2rem; }
</style>
</head>
<body>
${body}
<script>
// The signed OAuth query from the address bar, without the leading "?".
const oauthQuery = location.search.slice(1);

// POSTs JSON to a Better Auth endpoint and follows the redirect it asks for.
async function post(path, body) {
  const response = await fetch("/api/auth" + path, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ ...body, oauth_query: oauthQuery }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message || data.error_description || data.error || "Something went wrong (" + response.status + ")");
  if (data.url) { location.href = data.url; return null; }
  return data;
}

function showError(error) {
  const box = document.getElementById("error");
  box.textContent = error.message;
}
${script}
</script>
</body>
</html>`;
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      // The page may only run its own inline script and call this server.
      "content-security-policy":
        "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'",
      "cache-control": "no-store",
    },
  });
}

export function signInPage(): Response {
  return page(
    "Sign in",
    `<h1 id="heading">Sign in to Stockroom sales</h1>
<form id="form">
  <div id="name-field" hidden><label for="name">Your name</label><input id="name" autocomplete="name"></div>
  <label for="email">Email</label><input id="email" type="email" required autocomplete="email">
  <label for="password">Password (at least 10 characters)</label>
  <input id="password" type="password" required minlength="10" autocomplete="current-password">
  <button type="submit" id="submit">Sign in</button>
</form>
<p><button class="secondary" id="toggle" type="button">New here? Create an account</button></p>
<p class="error" id="error" role="alert"></p>`,
    `
let creating = false;
document.getElementById("toggle").addEventListener("click", () => {
  creating = !creating;
  document.getElementById("name-field").hidden = !creating;
  document.getElementById("name").required = creating;
  document.getElementById("heading").textContent = creating ? "Create your account" : "Sign in to Stockroom sales";
  document.getElementById("submit").textContent = creating ? "Create account" : "Sign in";
  document.getElementById("toggle").textContent = creating ? "Already have an account? Sign in" : "New here? Create an account";
});
document.getElementById("form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const email = document.getElementById("email").value;
  const password = document.getElementById("password").value;
  try {
    if (creating) await post("/sign-up/email", { name: document.getElementById("name").value, email, password });
    else await post("/sign-in/email", { email, password });
  } catch (error) { showError(error); }
});`,
  );
}

export function selectCompanyPage(): Response {
  return page(
    "Choose a company",
    `<h1>Which company are you connecting as?</h1>
<p class="muted">The app will see only this company's data. To use another company, connect again.</p>
<div id="companies">Loading…</div>
<p class="error" id="error" role="alert"></p>`,
    `
async function load() {
  const response = await fetch("/api/auth/organization/list", { headers: { accept: "application/json" } });
  const companies = response.ok ? await response.json() : [];
  const box = document.getElementById("companies");
  box.textContent = "";
  for (const company of companies) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = company.name;
    button.style.display = "block";
    button.addEventListener("click", async () => {
      try {
        await post("/organization/set-active", { organizationId: company.id });
        await post("/oauth2/continue", { postLogin: true });
      } catch (error) { showError(error); }
    });
    box.appendChild(button);
  }
  if (companies.length === 0) box.textContent = "You don't belong to any company yet.";
}
load().catch(showError);`,
  );
}

export function consentPage(): Response {
  return page(
    "Allow access",
    `<h1>Allow <span id="client">this app</span> to see your company's sales?</h1>
<p class="muted">It will act as you, in the company you chose, and can read your company's sales and settings, and save new orders. If you are an admin, it can also see the list of members and change the settings. After you allow it, you will return to <strong id="redirect">the app</strong>.</p>
<p>It asked for:</p>
<ul id="scopes"></ul>
<button type="button" id="allow">Allow</button>
<button type="button" id="deny" class="secondary">Deny</button>
<p class="error" id="error" role="alert"></p>`,
    `
const params = new URLSearchParams(location.search);
for (const scope of (params.get("scope") || "").split(" ").filter(Boolean)) {
  const item = document.createElement("li");
  item.textContent = scope;
  document.getElementById("scopes").appendChild(item);
}
// The app's name comes from its own registration, so we show the host it returns to as well.
fetch("/api/auth/oauth2/public-client?client_id=" + encodeURIComponent(params.get("client_id") || ""), { headers: { accept: "application/json" } })
  .then((response) => response.ok ? response.json() : null)
  .then((client) => {
    if (!client) return;
    if (client.client_name) document.getElementById("client").textContent = client.client_name;
    const redirect = params.get("redirect_uri") || (client.redirect_uris || [])[0];
    if (redirect) document.getElementById("redirect").textContent = new URL(redirect).host;
  })
  .catch(() => {});
document.getElementById("allow").addEventListener("click", () => post("/oauth2/consent", { accept: true }).catch(showError));
document.getElementById("deny").addEventListener("click", () => post("/oauth2/consent", { accept: false }).catch(showError));`,
  );
}
