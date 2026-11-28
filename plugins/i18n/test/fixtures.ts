/** Small projects in the layouts the plugin reads: path to file text. */
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

/** i18next: a folder per language, a file per namespace; keys are `ns:key`. */
export const i18next = {
  "package.json": json({ name: "app" }),
  "public/locales/en/common.json": json({
    title: "Hello",
    welcome: "Welcome, {{name}}!",
    items_one: "{{count}} item",
    items_other: "{{count}} items",
    nested: { save: "Save", cancel: "Cancel" },
    legacy: "Old text",
  }),
  "public/locales/en/home.json": json({ hero: "Build faster" }),
  "public/locales/fr/common.json": json({
    title: "Bonjour",
    welcome: "Bienvenue, {{nom}} !",
    items_one: "{{count}} élément",
    items_many: "{{count}} éléments",
    items_other: "{{count}} éléments",
    nested: { save: "Enregistrer" },
    obsolete: "Vieux",
  }),
  "public/locales/de/common.json": json({
    title: "Hallo",
    welcome: "Willkommen, {{name}}!",
    items_one: "{{count}} Ding",
    items_other: "{{count}} Dinge",
    nested: { save: "Speichern", cancel: "Abbrechen" },
    legacy: "",
  }),
  "public/locales/de/home.json": json({ hero: "Schneller bauen" }),
  "src/App.tsx": `import { useTranslation } from "react-i18next";
export function App({ kind, name, count }) {
  const { t } = useTranslation("common");
  return (
    <h1>
      {t("common:title")}
      {t('common:welcome', { name })}
      {t("items", { count })}
      {t("nested.save")}
      {t(\`nested.\${kind}\`)}
      {t("common:ghost")}
    </h1>
  );
}
`,
} satisfies Record<string, string>;

/** next-intl: one file per locale, namespaces are top-level objects. */
export const nextIntl = {
  "messages/en.json": json({
    Home: { title: "Welcome", cta: "Start" },
    Nav: { about: "About" },
  }),
  "messages/es.json": json({
    Home: { title: "Bienvenido" },
    Nav: { about: "Acerca de", extra: "Extra" },
  }),
  "app/page.tsx": `import { useTranslations } from "next-intl";
export default function Page() {
  const t = useTranslations("Home");
  return <p>{t("title")} {t('cta')}</p>;
}
`,
} satisfies Record<string, string>;

/** vue-i18n: YAML per locale; a file whose single top-level key is not a locale keeps it in its keys. */
export const vueI18n = {
  "src/locales/en.yaml": `app:
  title: My App
  greeting: "Hello, {name}!"
menu:
  - Home
  - About
note: |
  Two
  lines
`,
  "src/locales/de.yaml": `app:
  title: Meine App
menu:
  - Start
  - Info
note: Zwei
`,
  "src/locales/fr.yaml": `app:
  title: Mon appli
`,
  "src/App.vue": `<template><h1>{{ $t('app.title') }}</h1><p>{{ $t("app.greeting", { name }) }}</p></template>
`,
} satisfies Record<string, string>;

/** Rails: the locale is the top-level key, `devise.es.yml` pairs with `devise.en.yml`, `.key` is relative. */
export const rails = {
  "config/locales/en.yml": `en:
  hello: "Hello world"
  users:
    show:
      title: "User %{name}"
    index:
      title: Users
  inbox:
    one: "1 message"
    other: "%{count} messages"
`,
  "config/locales/es.yml": `es:
  hello: "Hola mundo"
  users:
    show:
      title: "Usuario"
  inbox:
    one: "1 mensaje"
    other: "%{count} mensajes"
`,
  "config/locales/devise.en.yml": `en:
  devise:
    failure:
      invalid: "Invalid email"
`,
  "app/views/users/show.html.erb": `<h1><%= t('.title', name: @user.name) %></h1>
<p><%= t "hello" %> <%= t('users.index.title') %></p>
`,
} satisfies Record<string, string>;

const HEADER = `msgid ""
msgstr ""
"Content-Type: text/plain; charset=UTF-8\\n"
"Plural-Forms: nplurals=2; plural=(n != 1);\\n"
`;

/** gettext: a template, a .po per language, the messages' own text is the source. */
export const gettext = {
  "locale/messages.pot": `${HEADER}
msgid "Hello, %s!"
msgstr ""

msgid "Save"
msgstr ""

msgctxt "menu"
msgid "File"
msgstr ""

msgid "One file"
msgid_plural "%d files"
msgstr[0] ""
msgstr[1] ""
`,
  "locale/fr/LC_MESSAGES/messages.po": `${HEADER}
msgid "Hello, %s!"
msgstr "Bonjour, %s !"

msgid "Save"
msgstr "Enregistrer"

msgctxt "menu"
msgid "File"
msgstr "Fichier"

msgid "One file"
msgid_plural "%d files"
msgstr[0] "Un fichier"
msgstr[1] "%d fichiers"
`,
  "locale/de/LC_MESSAGES/messages.po": `${HEADER}
msgid "Hello, %s!"
msgstr "Hallo!"

msgid "Save"
msgstr ""
`,
  "src/app.py": `print(_("Hello, %s!") % name)
print(gettext("Save"))
`,
} satisfies Record<string, string>;

/** Java: a bare bundle is the source, `_fr` suffixes the others; gradle.properties is no locale file. */
export const properties = {
  "gradle.properties": "org.gradle.jvmargs=-Xmx2g\n",
  "src/main/resources/messages.properties": `# greetings
greeting=Hello {0}
farewell: Goodbye
long = A very \\
    long line
`,
  "src/main/resources/messages_fr.properties": `greeting=Bonjour {0}\n`,
} satisfies Record<string, string>;
