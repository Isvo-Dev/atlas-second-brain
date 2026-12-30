/** What a job cannot do, because it runs when nobody is there to say yes. */
export default function JobLimits() {
  return (
    <p className="!m-0 text-xs leading-4 text-zinc-400 light:text-slate-600 max-w-[700px]">
      A job runs without you, so nobody can say yes to sending something out. It
      cannot use the web, mail, calendars, flows, tool servers, added skills or
      a database on another computer. Files it makes have no pictures from the
      web or from an online service.
    </p>
  );
}
