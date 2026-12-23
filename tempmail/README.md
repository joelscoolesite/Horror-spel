# TempMail

Je eigen tijdelijke e-mailadressen, op je telefoon en je pc. Alle mail die binnenkomt blijft bewaard tot jij hem weggooit.

## Online zetten (één keer)

1. Ga naar [app.netlify.com](https://app.netlify.com) en log in met GitHub.
2. Klik **Add new project** → **Import an existing project** → **GitHub** → kies **Horror-spel**.
3. Kies bij **Branch to deploy** de branch waar deze map in staat. De rest is al ingevuld.
4. Klik **Add environment variables** en maak er één:
   - Key: `APP_PASSWORD`
   - Value: een eigen wachtwoord van minstens 8 tekens (langer is beter)
5. Klik **Deploy**.

Wachtwoord later veranderen: **Manage** → **Keys and secrets**. Het werkt pas na een nieuwe deploy.

Op je telefoon: open de link in je browser en kies **Add to Home Screen**.

## Belangrijk

- **Gebruik dit niet voor belangrijke accounts.** De mails blijven bewaard, maar een adres kan ooit stoppen. Dan kan je daar geen wachtwoord meer mee resetten.
- **Je mails staan in je Netlify-project.** Verwijder je dat project, dan zijn ze weg.
- **Kies geen makkelijke naam** bij een eigen adres op Guerrilla Mail: wie de naam raadt, kan nieuwe mail lezen. Willekeurige namen zijn prima.
- Bijlagen worden alleen bewaard bij adressen van mail.tm.
- Sommige websites weigeren tijdelijke adressen. Kies dan een ander domein via het knopje naast **New address**.

## Hoe het werkt

- `public/` is de app zelf.
- `netlify/functions/api.mjs` doet het inloggen, adressen maken en mail ophalen.
- `netlify/functions/sync.mjs` haalt elke 20 minuten alle nieuwe mail op, ook als de app dicht is.
- De mail komt binnen via [mail.tm](https://mail.tm) of [Guerrilla Mail](https://www.guerrillamail.com) en wordt opgeslagen in Netlify Blobs.

## Zelf testen

```
npm install
npm test
npm run dev
```

`npm run dev` draait alles met een nagemaakte mail-dienst. Het wachtwoord is dan `testpassword`.
