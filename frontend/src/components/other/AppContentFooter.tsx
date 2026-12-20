import { NavLink } from "react-router-dom";
import { hasSupport } from "@/lib/helpers/support-links";
import { useTranslation, type PathOf, type TranslationSchema } from "@/lib/i18n";
import { useContactDialog } from "@/components/other/ContactDialog";
import { useSupportDialog } from "@/components/other/SupportDialog";
import { openCookieSettings } from "@/lib/helpers/consent";

export function AppContentFooter() {
  const { t } = useTranslation();
  const contact = useContactDialog();
  const support = useSupportDialog();

  return (
    <footer className="border-t mt-8">
      <div className="container mx-auto px-4 py-4 text-xs text-muted-foreground flex flex-wrap items-center justify-between gap-2">
        <span>{t("app.footer.fanProject")}</span>
        <span className="flex gap-3">
          <NavLink to="/blog" className="hover:text-foreground underline-offset-2 hover:underline">
            {t("app.footer.blog")}
          </NavLink>
          <NavLink
            to="/privacy"
            className="hover:text-foreground underline-offset-2 hover:underline"
          >
            {t("app.footer.privacy")}
          </NavLink>
          <NavLink to="/terms" className="hover:text-foreground underline-offset-2 hover:underline">
            {t("app.footer.terms")}
          </NavLink>
          <a
            href="https://github.com/sebmeister2077/the-cairn"
            target="_blank"
            rel="noopener noreferrer"
            className="hover:text-foreground underline-offset-2 hover:underline"
          >
            {t("app.footer.sourceCode")}
          </a>
          <button
            type="button"
            onClick={contact.openDialog}
            className="hover:text-foreground underline-offset-2 hover:underline cursor-pointer"
          >
            {t("app.footer.contact")}
          </button>
          {hasSupport && (
            <button
              type="button"
              onClick={support.openDialog}
              className="hover:text-foreground underline-offset-2 hover:underline cursor-pointer"
            >
              {t("app.footer.support")}
            </button>
          )}
          <button
            type="button"
            onClick={openCookieSettings}
            className="hover:text-foreground underline-offset-2 hover:underline cursor-pointer"
          >
            {t("app.footer.cookies")}
          </button>
        </span>
      </div>
    </footer>
  );
}
