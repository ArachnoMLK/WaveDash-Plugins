// GitHub (repository): popularity of a repository through the official API.
// Without a token GitHub allows 60 requests per hour and per IP address: 2 requests per refresh here (up to 6 with many releases).
// The optional token is only used for visits and clones, which GitHub reserves to people with access to the repository.
var API = 'https://api.github.com/repos/'
var PER_PAGE = 20, MAX_PAGES = 5                 // small pages: a release with many files weighs up to 150 KB
// Files read by automatic updaters or used as checksums: not downloads made by people.
var TECHNICAL = /\.(ya?ml|blockmap|sha\d+|sig|asc)$/i

function repoOf(raw, F) {
  var s = String(raw || '').trim().replace(/^(https?:\/\/)?(www\.)?github\.com\//i, '').replace(/[?#].*$/, '')
  var m = /^([A-Za-z0-9-]{1,39})\/([\w.-]{1,100}?)(?:\.git)?(?:\/.*)?$/.exec(s)
  if (!m) throw new Error(F ? 'Dépôt invalide : écris propriétaire/nom.' : 'Invalid repository: write owner/name.')
  return m[1] + '/' + m[2]
}

async function call(path, token) {
  var headers = { accept: 'application/vnd.github+json' }
  if (token) headers.authorization = 'Bearer ' + token
  return host.http(API + path, { headers: headers })
}

async function read(path, F) {
  var r = await call(path)
  if (r.status === 404) throw new Error(F ? 'Dépôt introuvable ou privé.' : 'Repository not found or private.')
  if (r.status === 403 || r.status === 429) throw new Error(F ? 'Limite de requêtes GitHub atteinte : nouvel essai à la prochaine actualisation.' : 'GitHub request limit reached: next try on the next refresh.')
  if (!r.ok) throw new Error((F ? 'GitHub a répondu ' : 'GitHub answered ') + r.status)
  return r.json()
}

async function readReleases(repo, F) {
  var all = []
  for (var page = 1; page <= MAX_PAGES; page++) {
    var part = await read(repo + '/releases?per_page=' + PER_PAGE + '&page=' + page, F)
    // Only the useful fields are kept: whole pages of a big repository fill the sandbox memory.
    part.forEach(function (r) {
      if (!r.draft) all.push({ id: r.id, title: r.name || r.tag_name, tag: r.tag_name, ts: Date.parse(r.published_at), files: r.assets.map(function (a) { return [a.name, a.download_count] }) })
    })
    if (part.length < PER_PAGE) return all
  }
  host.log((F ? 'Téléchargements : seules les versions les plus récentes sont comptées, ' : 'Downloads: only the latest releases are counted, ') + all.length)
  return all
}

/** Visits or clones of the last 14 days; null if the token does not give access (the rest of the page still works). */
async function readTraffic(repo, kind, token, F) {
  var r = await call(repo + '/traffic/' + kind, token)
  if (r.ok) return r.json()
  host.log((F ? 'Visites et clones indisponibles, GitHub a répondu ' : 'Visits and clones unavailable, GitHub answered ') + r.status
    + (r.status === 401 ? (F ? ' (jeton refusé ou expiré)' : ' (token rejected or expired)') : ''))
  return null
}

function sumDownloads(files) { return files.reduce(function (s, f) { return s + (TECHNICAL.test(f[0]) ? 0 : f[1]) }, 0) }

function trafficTable(views, clones, F) {
  var days = {}
  views.views.forEach(function (v) { days[v.timestamp.slice(0, 10)] = [v.count, v.uniques, 0] })
  if (clones) clones.clones.forEach(function (c) { var k = c.timestamp.slice(0, 10); (days[k] = days[k] || [0, 0, 0])[2] = c.count })
  return { title: F ? 'Visites par jour' : 'Visits per day', columns: F ? ['Jour', 'Vues', 'Visiteurs', 'Clones'] : ['Day', 'Views', 'Visitors', 'Clones'],
    rows: Object.keys(days).sort().reverse().map(function (k) { return [k].concat(days[k]) }) }
}

var plugin = {
  resolve: async function (ctx) {
    var F = ctx.lang === 'fr', d = await read(repoOf(ctx.inputs.repo, F), F)
    return { externalId: String(d.id), displayName: d.full_name }
  },

  refresh: async function (ctx) {
    var F = ctx.lang === 'fr', repo = repoOf(ctx.inputs.repo, F), token = String(ctx.secrets.token || '').trim()
    var d = await read(repo, F)
    var items = (await readReleases(repo, F)).map(function (r) {
      return { id: String(r.id), title: r.title, ts: r.ts, fields: { downloads: sumDownloads(r.files), files: r.files.length },
        detail: { chips: [r.tag], table: { columns: F ? ['Fichier', 'Téléchargements'] : ['File', 'Downloads'], rows: r.files.slice(0, 80) } } }
    })
    var metrics = { stars: d.stargazers_count, forks: d.forks_count, watchers: d.subscribers_count, issues: d.open_issues_count,
      downloads: items.reduce(function (s, it) { return s + it.fields.downloads }, 0) }
    if (items.length) metrics.downloads_latest = items[0].fields.downloads

    var tables = []
    if (token) {
      var views = await readTraffic(repo, 'views', token, F), clones = views && await readTraffic(repo, 'clones', token, F)
      if (views) { metrics.views_14d = views.count; metrics.visitors_14d = views.uniques; tables.push(trafficTable(views, clones, F)) }
      if (clones) metrics.clones_14d = clones.count
    }
    if (items.length) tables.unshift({ title: F ? 'Téléchargements par version' : 'Downloads per release', columns: F ? ['Version', 'Téléchargements'] : ['Release', 'Downloads'],
      rows: items.slice(0, 80).map(function (it) { return [it.title, it.fields.downloads] }) })
    var chips = [d.full_name]
    if (d.language) chips.push(d.language)
    return { metrics: metrics, items: items, summary: { chips: chips, tables: tables } }
  }
}
