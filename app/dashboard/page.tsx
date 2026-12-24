import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { sql } from "@/lib/db";
import { canAccessBackoffice } from "@/lib/loyalty";
import { AppNav } from "@/components/app-nav";
import { PwaInstallHint } from "@/components/pwa-install-hint";
import Link from "next/link";
import { transactionTypeLabel } from "@/lib/transaction-history";

export default async function DashboardPage() {
  const session = await getSession();
  if (!session) redirect("/login");
  if (!canAccessBackoffice(session.role)) redirect("/s");
  const [restaurant] = await sql`select name, slug, logo_url, onboarding_step from establishments where id = ${session.establishmentId}`;
  const [program] = await sql`select mode, program_name, reward_threshold, reward_label from loyalty_programs where establishment_id = ${session.establishmentId}`;
  const [stats] = await sql`
    select
      (select count(*)::int from customers where establishment_id=${session.establishmentId} and deleted_at is null) customers,
      (select count(*)::int from cards where establishment_id=${session.establishmentId} and active=true) active_cards,
      (select coalesce(sum(case when delta>0 then delta else 0 end),0)::int from transactions where establishment_id=${session.establishmentId}) units_issued,
      (select count(*)::int from transactions where establishment_id=${session.establishmentId} and type='redeem') rewards_redeemed,
      (select count(distinct card_id)::int from transactions where establishment_id=${session.establishmentId} and type='earn' and created_at >= now()-interval '7 days') active_week,
      (select count(*)::int from transactions where establishment_id=${session.establishmentId}) transactions,
      (select count(*)::int from staff_users where establishment_id=${session.establishmentId} and role<>'OWNER' and active=true) team_members,
      (select count(*)::int from product_events where establishment_id=${session.establishmentId} and event_type='JOIN_PAGE_VIEW') join_views,
      (select count(*)::int from product_events where establishment_id=${session.establishmentId} and event_type='JOIN_SUBMIT') join_submits,
      (select count(*)::int from product_events where establishment_id=${session.establishmentId} and event_type='SCAN_SUCCESS') scan_success,
      (select count(*)::int from product_events
        where establishment_id=${session.establishmentId}
          and event_type='SCAN_SUCCESS'
          and created_at >= (date_trunc('day', now() at time zone 'Europe/Paris') at time zone 'Europe/Paris')) scan_today,
      (select count(*)::int
        from cards c
        join loyalty_programs p on p.establishment_id=c.establishment_id
        join customers u on u.id=c.customer_id
        where c.establishment_id=${session.establishmentId}
          and c.active=true and u.deleted_at is null and p.active=true
          and c.balance >= p.reward_threshold) rewards_available,
      (select count(*)::int from product_events where establishment_id=${session.establishmentId} and event_type='SCAN_FAILED') scan_failed,
      (select coalesce(percentile_cont(0.5) within group (order by duration_ms),0)::int from product_events where establishment_id=${session.establishmentId} and event_type='SCAN_SUCCESS') scan_p50,
      (select coalesce(percentile_cont(0.95) within group (order by duration_ms),0)::int from product_events where establishment_id=${session.establishmentId} and event_type='SCAN_SUCCESS') scan_p95,
      (select count(distinct card_id)::int from transactions where establishment_id=${session.establishmentId} and type='earn') cards_with_activity,
      (select count(*)::int from (
        select card_id from transactions
        where establishment_id=${session.establishmentId} and type='earn'
        group by card_id
        having count(distinct date_trunc('day', created_at at time zone 'Europe/Paris')) >= 2
      ) recurring) cards_recurring
  `;
  const latest = await sql`
    select t.id,t.type,t.delta,t.balance_after,t.unit,t.created_at,c.short_code,u.first_name
    from transactions t join cards c on c.id=t.card_id join customers u on u.id=c.customer_id
    where t.establishment_id=${session.establishmentId} order by t.created_at desc limit 8
  `;
  const joinConversion = Number(stats.join_views) > 0 ? Math.round((Number(stats.join_submits) / Number(stats.join_views)) * 100) : 0;
  const scans = Number(stats.scan_success) + Number(stats.scan_failed);
  const scanErrorRate = scans > 0 ? Math.round((Number(stats.scan_failed) / scans) * 100) : 0;
  const recurringRate = Number(stats.cards_with_activity) > 0 ? Math.round((Number(stats.cards_recurring) / Number(stats.cards_with_activity)) * 100) : 0;

  const onboardingPending = session.role === "OWNER" && restaurant.onboarding_step !== null && Number(restaurant.onboarding_step) < 5;
  const commerceDone = Number(restaurant.onboarding_step) >= 2 || Boolean(restaurant.logo_url);
  const testDone = Number(stats.transactions) > 0;
  const checklist: { label: string; done: boolean; href: string }[] = [
    { label: "Compte créé", done: true, href: "/dashboard" },
    { label: "Commerce configuré", done: commerceDone, href: "/dashboard/settings" },
    { label: "Programme fidélité configuré", done: restaurant.onboarding_step === null || Number(restaurant.onboarding_step) >= 3, href: "/dashboard/program" },
    { label: "Imprimer le QR", done: false, href: "/dashboard/poster" },
    { label: "Installer Retiko sur le téléphone caisse", done: false, href: "/s" },
    { label: "Faire un premier test", done: testDone, href: "/s" },
    // Sorti du parcours de configuration (#151) : utile, jamais bloquant.
    { label: "Ajouter un employé (facultatif)", done: Number(stats.team_members) > 0, href: "/dashboard/employees" },
  ];
  const nextStep = !commerceDone
    ? { text: "Étape suivante : personnalise ton commerce (logo et couleur).", href: "/dashboard/settings", cta: "Configurer mon commerce" }
    : !testDone
      ? { text: "Étape suivante : imprime ton QR client et fais un premier test.", href: "/dashboard/poster", cta: "Imprimer mon QR" }
      : { text: "Ton programme est prêt. Retiko peut accueillir de vrais clients.", href: "/s", cta: "Ouvrir le scanner" };

  return <><AppNav restaurantName={restaurant.name}/><main className="shell page">
    <div className="section-head"><div><span className="eyebrow">{program.mode === "STAMPS" ? "Tampons" : "Points"}</span><h2 style={{margin:"12px 0 4px"}}>{program.program_name}</h2><p className="muted">{program.reward_threshold} unités = {program.reward_label}</p></div><Link className="btn btn-accent" href="/s">Ouvrir le scanner</Link></div>
    {onboardingPending && <section className="notice" style={{marginBottom:18}}><p>La configuration de ton commerce est en cours. Reprends là où tu t’es arrêté.</p><Link className="btn btn-primary" href="/onboarding">Reprendre la configuration</Link></section>}
    <PwaInstallHint/>
    <section className="card dashboard-next-step" style={{marginTop:18}}>
      <div className="section-head"><div><span className="eyebrow">Étape suivante</span><p style={{margin:"10px 0 0", fontSize:17, fontWeight:700}}>{nextStep.text}</p></div><Link className="btn btn-primary" href={nextStep.href}>{nextStep.cta}</Link></div>
      <div className="grid grid-3" style={{marginTop:6}}>
        {checklist.map((item) => <Link key={item.label} href={item.href} style={{color: item.done ? "var(--success)" : "var(--text)"}}>{item.done ? "✓" : "○"} {item.label}</Link>)}
      </div>
      <details style={{marginTop:16}}>
        <summary style={{cursor:"pointer", fontWeight:700}}>Guide de mise en route en caisse</summary>
        <ol style={{paddingLeft:20, lineHeight:1.7}}>
          <li><Link href="/dashboard/settings">Vérifie ton commerce</Link>. Ajoute ton logo et choisis les couleurs de ta carte.</li>
          <li><Link href="/dashboard/program">Règle ton programme</Link>. Par exemple, choisis les tampons, un seuil de 10 et un café offert. Vérifie la récompense avant de diffuser le QR.</li>
          <li><Link href="/dashboard/employees">Crée un accès par employé</Link>. Garde ton mot de passe propriétaire pour toi.</li>
          <li>Sur le téléphone de caisse, connecte-toi et ouvre le <Link href="/s">scanner</Link>. Autorise la caméra. Pour retrouver le scanner sur ton écran d’accueil, utilise le menu de partage sur iPhone ou le menu du navigateur sur Android.</li>
          <li><Link href="/dashboard/poster">Imprime ton affiche</Link>. Scanne le QR avec un autre téléphone et inscris-toi avec ton adresse de test. Le QR de l’affiche sert à créer la carte. Celui de la carte sert à la créditer.</li>
          <li>Scanne la carte en caisse ou saisis son code court si la caméra est indisponible. Ajoute un tampon et vérifie le nouveau solde dans les <Link href="/dashboard/transactions">transactions</Link>. Ce test compte comme un vrai passage.</li>
          <li>Au seuil prévu, remets la récompense, sélectionne « Utiliser la récompense » et confirme une seule fois. En cas de doute, vérifie les transactions avant de recommencer.</li>
        </ol>
        <p>Besoin d’aide pour la configuration ou le premier essai en caisse ? <a href="mailto:contact@retiko.fr?subject=Accompagnement%20Retiko">Demande les modalités et le tarif de l’accompagnement facultatif</a>.</p>
      </details>
      {!testDone && <div className="notice" style={{marginTop:16}}>
        <strong style={{display:"block", marginBottom:8}}>Comment faire mon premier test ?</strong>
        <ol style={{margin:0, paddingLeft:20, lineHeight:1.7}}>
          <li>Ouvre ton QR d’inscription (onglet séparé ou téléphone perso).</li>
          <li>Crée une carte de test avec ton propre email.</li>
          <li>Présente cette carte au scanner Retiko.</li>
          <li>Crédite un passage et vérifie que le solde bouge.</li>
        </ol>
        <p className="muted" style={{marginTop:8, marginBottom:0}}>Aucune donnée n’est créée automatiquement : le test utilise le vrai parcours client.</p>
      </div>}
    </section>
    {/* Premier niveau : ce qu'un commerce regarde chaque jour. */}
    <section className="grid grid-4 dashboard-kpis" style={{marginTop:18}} aria-label="L’essentiel">
      <div className="card metric"><strong>{stats.customers}</strong><span>clients inscrits</span></div>
      <div className="card metric"><strong>{stats.scan_today}</strong><span>scans du jour</span></div>
      <div className="card metric"><strong>{stats.rewards_available}</strong><span>récompenses disponibles</span></div>
      <div className="card metric"><strong>{stats.rewards_redeemed}</strong><span>récompenses utilisées</span></div>
    </section>
    <section className="grid grid-3 dashboard-secondary-kpis" style={{marginTop:18}}>
      <div className="card metric"><strong>{stats.active_cards}</strong><span>cartes actives</span></div>
      <div className="card metric"><strong>{stats.units_issued}</strong><span>unités distribuées</span></div>
      <div className="card metric"><strong>{recurringRate} %</strong><span>clients revenus sur ≥2 jours</span></div>
    </section>
    <section className="card" style={{marginTop:18}}><div className="section-head"><div><h3>Dernières transactions</h3><p className="muted">{stats.active_week} clients actifs sur 7 jours</p></div><Link className="btn" href="/dashboard/transactions">Tout voir</Link></div>{latest.length === 0 ? <div className="empty-state"><strong>Aucun passage enregistré.</strong><p>Fais ton premier test ou attends ton premier vrai client.</p><Link className="btn btn-primary" href="/s">Ouvrir le scanner</Link></div> : <div className="table-wrap table-cards"><table role="table"><thead role="rowgroup"><tr role="row"><th role="columnheader">Client</th><th role="columnheader">Action</th><th role="columnheader">Variation</th><th role="columnheader">Solde</th><th role="columnheader">Date</th></tr></thead><tbody role="rowgroup">{latest.map((row)=><tr role="row" key={String(row.id)}><td role="cell" className="cell-title">{row.first_name || row.short_code}</td><td role="cell" data-label="Action">{transactionTypeLabel(String(row.type))}</td><td role="cell" data-label="Variation">{Number(row.delta)>0?"+":""}{row.delta}</td><td role="cell" data-label="Solde">{row.balance_after}</td><td role="cell" data-label="Date">{new Date(row.created_at).toLocaleString("fr-FR")}</td></tr>)}</tbody></table></div>}</section>
    <section className="grid grid-2" style={{marginTop:18}}><div className="card"><h3>QR d’inscription</h3><p className="muted">Lien public du commerce : <code>/j/{restaurant.slug}</code></p><Link className="btn" href="/dashboard/poster">Créer l’affiche A4</Link></div><div className="card"><h3>Wallet</h3><p className="muted">Vérifie si tes clients peuvent ajouter leur carte à Apple Wallet ou Google Wallet.</p><Link className="btn" href="/dashboard/wallet">Voir l’état Wallet</Link></div></section>
    {/* Télémétrie utile au pilote (gate p95), gardée intacte mais hors du premier niveau. */}
    <details className="card disclosure" style={{marginTop:18}}>
      <summary>Indicateurs techniques du scanner (pilote)</summary>
      <p className="muted">Fiabilité et rapidité du scanner, suivies pendant le pilote. Rien à faire de ton côté tant que tout fonctionne en caisse.</p>
      <section className="grid grid-3 dashboard-secondary-kpis">
        <div className="card metric"><strong>{joinConversion} %</strong><span>conversion inscription</span></div>
        <div className="card metric"><strong>{stats.scan_success}</strong><span>scans réussis</span></div>
        <div className="card metric"><strong>{stats.scan_failed}</strong><span>scans échoués</span></div>
        <div className="card metric"><strong>{scanErrorRate} %</strong><span>taux d’erreur scanner</span></div>
        <div className="card metric"><strong>{stats.scan_p50} ms</strong><span>p50 QR → fiche client</span></div>
        <div className="card metric"><strong>{stats.scan_p95} ms</strong><span>p95 QR → fiche client</span></div>
      </section>
    </details>
  </main></>;
}
