import Link from "@/components/app-link";
import { Spot } from "@/components/spot";
import { withBasePath } from "@/lib/base-path";
import { weekSummary, type StaffHomeData } from "@/lib/staff-home";
import styles from "./home.module.css";

// Las dos acciones: una sola llena por pantalla (A3-16): New order desde 768 px, Receive a tube por debajo; la hoja del
// módulo cambia cuál se ve llena, con los mismos tokens de .button y .button.secondary.
function Actions() {
  return <div className={styles.actions}>
    <Link className={`button secondary ${styles.fillNarrow}`} href="/receive">Receive a tube</Link>
    <Link className={`button ${styles.fillWide}`} href="/new-order">New order</Link>
  </div>;
}

// La portada del personal (A3-16, auditoría del 2026-12-04), de arriba abajo: la búsqueda de la barra (pedidos; si
// ninguno coincide, el Pipeline ofrece "Find patient"), lo que espera a esta persona, lo que llegó esta semana por
// cliente y las dos acciones. Sin nada que esperar ni noticias de la semana, un solo estado vacío con las acciones.
export function StaffHome({ data }: { data: StaffHomeData }) {
  // "Nothing is waiting for you." solo cuando cada fuente se leyó (revisión u20); si no, la página dice qué no se leyó.
  const quiet = !data.waiting.length && !data.week.length && !data.unread.length;
  return <>
    <div className="page-heading">
      <div><div className="eyebrow">Lab work</div><h1>Home</h1><p>What is waiting for you, what came in this week, and where to start.</p></div>
    </div>
    <form className={styles.search} action={withBasePath("/pipeline")} method="get" role="search">
      <label className="section-title" htmlFor="home-search">Find an order or a patient</label>
      <div className={styles.searchRow}>
        <span className="inline-search"><input id="home-search" name="q" type="search" placeholder="Order code, sample code or patient code" /></span>
        <button type="submit" className="button secondary">Search</button>
      </div>
    </form>
    {quiet
      ? <div className="empty-state" role="status"><Spot name="empty" /><strong>Nothing is waiting for you.</strong>
        <p>No client request, shipment, signature or tube needs you, and nothing arrived or was released this week.</p><Actions /></div>
      : <>
        <section className={styles.block} aria-labelledby="waiting-title">
          <h2 id="waiting-title" className="section-title">Waiting for you</h2>
          {data.waiting.length
            ? <ul className="order-list compact">{data.waiting.map(line => <li key={`${line.key}:${line.href}`}><Link className="order-choice" href={line.href}>
              {line.label}{line.detail && <small>{line.detail}</small>}
            </Link></li>)}</ul>
            : !data.unread.length && <p className="muted">Nothing is waiting for you.</p>}
          {data.unread.length > 0 && <p className="muted">Some counts could not be read: {data.unread.join(", ")}.</p>}
        </section>
        <section className={styles.block} aria-labelledby="week-title">
          <h2 id="week-title" className="section-title">This week</h2>
          {data.week.length
            ? <ul className="order-list compact">{data.week.map(row => <li key={row.client.id}><Link className="order-choice" href={`/clients/${encodeURIComponent(row.client.id)}`}>
              <span className="client-name"><span className="color-square" data-color={row.client.color ?? "shared"} aria-hidden="true" />{row.client.name}</span>
              <small>{weekSummary(row)}</small>
            </Link></li>)}</ul>
            : <p className="muted">{data.unread.length ? "Some counts could not be read." : "Nothing arrived or was released in the last 7 days."}</p>}
        </section>
        <section className={styles.block} aria-labelledby="start-title">
          <h2 id="start-title" className="section-title">Start something</h2>
          <Actions />
        </section>
      </>}
  </>;
}
