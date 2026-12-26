import { Component, Suspense, useCallback, useEffect, useRef, type ReactNode } from 'react';
import { SourceContext, useSource, type TenderSource } from './data/source.ts';
import { LanguageContext, useLanguage } from './language.ts';
import { Agent } from './pages/Agent.tsx';
import { CompanyPage } from './pages/CompanyPage.tsx';
import { HowItWorks } from './pages/HowItWorks.tsx';
import { Questions } from './pages/Questions.tsx';
import { TenderPage } from './pages/TenderPage.tsx';
import { Tenders } from './pages/Tenders.tsx';
import { TriageList } from './pages/TriageList.tsx';
import { hrefOf, parseRoute, replaceRoute, useHash, type Page, type Route } from './route.ts';
import { SessionContext, useNewSession, useSession } from './session.ts';

const CODE = 'https://github.com/yuvalRipkin/tenders-agent';

export function App({ source }: { source: TenderSource }) {
  const main = useRef<HTMLElement>(null);
  const toTop = useCallback(() => {
    window.scrollTo(0, 0);
    main.current?.focus({ preventScroll: true });
  }, []);
  const route = parseRoute(useHash(toTop));
  const { language } = route;
  const session = useNewSession(source);

  useEffect(() => {
    document.documentElement.lang = language;
    document.documentElement.dir = language === 'he' ? 'rtl' : 'ltr';
  }, [language]);

  return (
    <SourceContext value={source}>
      <SessionContext value={session}>
        <LanguageContext value={language}>
          <Header route={route} />
          <main ref={main} tabIndex={-1}>
            <LoadError page={hrefOf({ ...route, language: 'en' })} message={<LoadFailed />}>
              <Suspense fallback={null}>
                <CurrentPage route={route} />
              </Suspense>
            </LoadError>
          </main>
          <Footer />
        </LanguageContext>
      </SessionContext>
    </SourceContext>
  );
}

function CurrentPage({ route }: { route: Route }) {
  const { started } = useSession();
  const triage = route.tenderId ? started[route.tenderId] : undefined;
  // After a reload there are no questions any more, and the tender is shown.
  if (route.tenderId && route.params.question && triage && (triage.step === 'asking' || triage.step === 'done')) {
    return <Questions route={route} id={route.tenderId} questions={triage.questions} replies={triage.replies} />;
  }
  if (route.tenderId) return <TenderPage key={route.tenderId} id={route.tenderId} under={route.page} />;
  if (route.page === 'triage') return <TriageList />;
  if (route.page === 'company') return <CompanyPage triageOf={route.params.for} />;
  if (route.page === 'agent') return <Agent question={route.params.q} about={route.params.about} />;
  if (route.page === 'how-it-works') return <HowItWorks />;
  return <Tenders route={route} />;
}

function Header({ route }: { route: Route }) {
  const { t, language } = useLanguage();
  const pages: [Page, string][] = [
    ['tenders', t('Tenders', 'מכרזים')],
    ['triage', t('Triage', 'טריאז')],
    ['agent', t('Agent', 'הסוכן')],
    ['how-it-works', t('How it works', 'איך זה עובד')],
  ];
  const other = language === 'he' ? 'en' : 'he';
  // The company facts are part of the triage.
  const under = route.page === 'company' ? 'triage' : route.page;
  const here = pages.find(([page]) => page === under)?.[1];
  return (
    <header>
      <title>{`${here} · ${t('Tenders agent', 'סוכן מכרזים')}`}</title>
      <div className="bar">
        <nav aria-label={t('Main', 'ראשי')}>
          {pages.map(([page, name]) => (
            <a key={page} href={hrefOf({ language, page, params: {} })} aria-current={page === under ? 'page' : undefined}>
              {name}
            </a>
          ))}
        </nav>
        <button type="button" lang={other} onClick={() => replaceRoute({ ...route, language: other })}>
          {other === 'he' ? 'עברית' : 'English'}
        </button>
      </div>
    </header>
  );
}

function Footer() {
  const { t } = useLanguage();
  const { chat } = useSource();
  return (
    <footer>
      <p>
        {t(
          'This is a demo. The tenders are real and were saved on 26 December 2026, and the company is made up.' + (chat ? '' : ' Nothing here runs a model.'),
          'זו הדגמה. המכרזים אמיתיים ונשמרו ב-26 בדצמבר 2026, והחברה בדויה.' + (chat ? '' : ' שום דבר כאן לא מפעיל מודל.'),
        )}
      </p>
      <a href={CODE}>{t('Source code', 'קוד המקור')}</a>
    </footer>
  );
}

function LoadFailed() {
  const { t } = useLanguage();
  return (
    <>
      <h1>{t('This page did not load', 'העמוד לא נטען')}</h1>
      <button type="button" className="button" onClick={() => window.location.reload()}>{t('Try again', 'לנסות שוב')}</button>
    </>
  );
}

class LoadError extends Component<{ page: string; message: ReactNode; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override componentDidUpdate(before: { page: string }) {
    if (this.state.failed && before.page !== this.props.page) this.setState({ failed: false });
  }
  override render() {
    return this.state.failed ? this.props.message : this.props.children;
  }
}
