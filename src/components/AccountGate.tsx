"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/browser";
import { useT } from "./I18n";

/** Whether someone is signed in, from the browser session; null until it's known. */
export function useSignedIn() {
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  useEffect(() => {
    const supabase = createClient();
    supabase.auth.getSession().then(({ data }) => setSignedIn(!!data.session));
    const { data } = supabase.auth.onAuthStateChange((_e, session) => setSignedIn(!!session));
    return () => data.subscription.unsubscribe();
  }, []);
  return signedIn;
}

/** Shown in place of a print or download when nobody is signed in: the tools are free to use, saving needs an account. */
export function AccountNeeded() {
  const t = useT().tools;
  const ref = useRef<HTMLParagraphElement>(null);
  // a tap on print or download must show something: bring the note into view, unless one is already on screen
  useEffect(() => {
    const onScreen = (el: Element) => {
      const r = el.getBoundingClientRect();
      return r.bottom > 0 && r.top < window.innerHeight;
    };
    if (![...document.querySelectorAll(".account-needed")].some(onScreen)) ref.current?.scrollIntoView({ block: "nearest" });
  }, []);
  return (
    <p ref={ref} className="account-needed" role="alert">
      🔒 {t.needAccount}{" "}
      <Link className="btn sm primary" href="/sign-in?new=1">
        {t.needAccountCta}
      </Link>
    </p>
  );
}
