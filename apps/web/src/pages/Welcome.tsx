import { useLingui } from "@lingui/react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { desktopBridge } from "../lib/desktop";
import { setUiLocale } from "../lib/i18n";
import { WindowChrome } from "./WindowChrome";
import { BadgeStage } from "./welcome-badge";
import type { BotRole, WelcomeLanguage } from "./welcome-copy";
import { COPY, RELAY, ROLES } from "./welcome-copy";
import "./welcome.css";

const LANGUAGES: { id: WelcomeLanguage; label: string; locale: "zh-CN" | "en"; lang: string }[] = [
  { id: "zh", label: "中文", locale: "zh-CN", lang: "zh-CN" },
  { id: "en", label: "EN", locale: "en", lang: "en" },
];

type RoleRow = Pick<BotRole, "title" | "does" | "tryIt"> & {
  key: string;
  tone?: BotRole["tone"];
  name?: BotRole["name"];
};

const ROLE_ROWS: RoleRow[] = [
  ...ROLES.map((role) => ({ ...role, key: role.number })),
  { ...RELAY, key: "relay" },
];

function Arrow() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
      <path
        d="M3 9h11M10 4.5 14.5 9 10 13.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function BrandMark() {
  return (
    <svg className="rk-brand-mark" viewBox="0 0 30 30" aria-hidden="true">
      <circle cx="15" cy="15" r="15" />
      <rect x="9.5" y="9" width="4" height="12" rx="2" />
      <rect x="16.5" y="9" width="4" height="12" rx="2" />
    </svg>
  );
}

function Actions({ language }: { language: WelcomeLanguage }) {
  return (
    <div className="rk-actions">
      <Link to="/sign-in" className="rk-button rk-button-primary app-no-drag">
        {COPY.signIn[language]}
        <Arrow />
      </Link>
      <Link to="/sign-up" className="rk-button rk-button-quiet app-no-drag">
        {COPY.signUp[language]}
      </Link>
    </div>
  );
}

function quote(text: string, language: WelcomeLanguage): string {
  return language === "zh" ? `「${text}」` : `“${text}”`;
}

export function WelcomePage() {
  const { i18n } = useLingui();
  const [language, setLanguage] = useState<WelcomeLanguage>(() =>
    i18n.locale.startsWith("zh") ? "zh" : "en",
  );
  const current = LANGUAGES.find((option) => option.id === language) ?? LANGUAGES[1];

  const choose = (option: (typeof LANGUAGES)[number]) => {
    setLanguage(option.id);
    // The choice carries into sign-in and the app.
    void setUiLocale(option.locale);
  };

  return (
    <div className="rk-welcome" lang={current?.lang} data-rakazo-surface="welcome">
      <header className="rk-header rk-on-cobalt app-drag">
        {desktopBridge() ? <WindowChrome /> : null}
        <div className="rk-brand">
          <BrandMark />
          <span>{COPY.brand[language]}</span>
        </div>
        <fieldset className="rk-language app-no-drag">
          <legend className="sr-only">{COPY.language[language]}</legend>
          {LANGUAGES.map((option) => (
            <button
              key={option.id}
              type="button"
              lang={option.lang}
              aria-pressed={option.id === language}
              onClick={() => choose(option)}
            >
              {option.label}
            </button>
          ))}
        </fieldset>
        <Link to="/sign-in" className="rk-button rk-button-quiet app-no-drag">
          {COPY.signIn[language]}
        </Link>
      </header>
      <main>
        <section className="rk-hero rk-on-cobalt">
          <div className="rk-hero-copy">
            <h1>{COPY.headline[language]}</h1>
            <p className="rk-lede">{COPY.lede[language]}</p>
            <Actions language={language} />
            <p className="rk-seats">{COPY.seats[language]}</p>
          </div>
          <BadgeStage language={language} />
        </section>

        <div className="rk-papers">
          <section className="rk-sheet" aria-labelledby="rk-onboarding">
            <h2 id="rk-onboarding">{COPY.onboardingTitle[language]}</h2>
            <ol className="rk-steps">
              {COPY.steps.map((step) => (
                <li key={step.en}>
                  <p>{step[language]}</p>
                </li>
              ))}
            </ol>
          </section>

          <section className="rk-sheet" aria-labelledby="rk-roles">
            <h2 id="rk-roles">{COPY.rolesTitle[language]}</h2>
            <table className="rk-roles">
              <thead>
                <tr>
                  <th scope="col">{COPY.rolesColumns.role[language]}</th>
                  <th scope="col">{COPY.rolesColumns.does[language]}</th>
                  <th scope="col">{COPY.rolesColumns.tryIt[language]}</th>
                </tr>
              </thead>
              <tbody>
                {ROLE_ROWS.map((role) => (
                  <tr key={role.key}>
                    <th scope="row">
                      <div className="rk-role">
                        <span className="rk-role-dot" data-tone={role.tone} aria-hidden="true" />
                        <div>
                          <strong>{role.title[language]}</strong>
                          {role.name ? <small>{role.name[language]}</small> : null}
                        </div>
                      </div>
                    </th>
                    <td>{role.does[language]}</td>
                    <td className="rk-try">
                      <span>{quote(role.tryIt[language], language)}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          <section className="rk-sheet" aria-labelledby="rk-desk">
            <h2 id="rk-desk">{COPY.deskTitle[language]}</h2>
            <dl className="rk-desk-rows">
              {COPY.deskRows.map((row) => (
                <div key={row.item.en}>
                  <dt>
                    <strong>{row.item[language]}</strong>
                    <span>{row.role[language]}</span>
                  </dt>
                  <dd>{row.notes[language]}</dd>
                </div>
              ))}
            </dl>
            <div className="rk-stamp" aria-hidden="true">
              <span>
                <small>RAKAZO × 无影</small>
                {COPY.approved[language]}
              </span>
            </div>
          </section>
        </div>

        <section className="rk-close rk-on-cobalt" aria-labelledby="rk-close">
          <h2 id="rk-close">{COPY.closeTitle[language]}</h2>
          <Actions language={language} />
        </section>
      </main>
      <footer className="rk-footer rk-on-cobalt">
        <a href="https://github.com/elie222/rakazo" target="_blank" rel="noopener noreferrer">
          {COPY.openSource[language]}
        </a>
      </footer>
    </div>
  );
}
