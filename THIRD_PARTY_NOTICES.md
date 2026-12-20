# Third-party notices for the TestImprint platform source

Third-party material retains its own license. The project license does not
grant trademark rights in third-party names or logos.

## Inline icons

Some SVG paths in the interface match or adapt icons from these projects.
The notices below cover those paths wherever they appear.

### MIT License

- [Feather](https://github.com/feathericons/feather/blob/master/LICENSE),
  including the sign-out and settings icons in the dashboard sidebar.
  Copyright (c) 2013-2023 Cole Bemis
- [Feather icons in Lucide](https://github.com/lucide-icons/lucide/blob/main/LICENSE),
  including the sign-out icon.
  Copyright (c) 2013-present Cole Bemis
- [Heroicons v1](https://github.com/tailwindlabs/heroicons/blob/v1.0.6/LICENSE),
  including the right chevron in the test case list.
  Copyright (c) 2020 Refactoring UI Inc.

```text
Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### ISC License

[Lucide](https://github.com/lucide-icons/lucide/blob/main/LICENSE),
including the paired chevrons in the dashboard sidebar.

```text
Copyright (c) 2026 Lucide Icons and Contributors

Permission to use, copy, modify, and/or distribute this software for any purpose
with or without fee is hereby granted, provided that the above copyright notice
and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND
FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS
OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER
TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF
THIS SOFTWARE.
```

## Google sign-in

The multicolor Google “G” in `src/components/GoogleSignIn.tsx` identifies
Google account actions. Google and the Google logo are trademarks of Google
LLC. See the [Sign in with Google branding guidelines](https://developers.google.com/identity/branding-guidelines).

## Resources loaded by the browser

- `index.html` requests [Inter](https://github.com/google/fonts/blob/main/ofl/inter/OFL.txt)
  and [Outfit](https://github.com/google/fonts/blob/main/ofl/outfit/OFL.txt)
  from Google Fonts. Both use the SIL Open Font License 1.1.
- `public/api-playground.html` loads [Swagger UI](https://github.com/swagger-api/swagger-ui/blob/main/LICENSE)
  from UNPKG under the Apache License 2.0.

## Installed dependencies

The source tree lists npm dependencies in `package-lock.json`. Anyone
redistributing a compiled web app, image or other bundle should include the
licenses and notices for the components that the artifact contains. Examples
include Playwright's `NOTICE` and `ThirdPartyNotices.txt` and the additional
notices in `axe-core/LICENSE-3RD-PARTY.txt`.

[axe-core](https://github.com/dequelabs/axe-core) and
[@axe-core/playwright](https://github.com/dequelabs/axe-core-npm)
use the [Mozilla Public License 2.0](https://www.mozilla.org/en-US/MPL/2.0/).
If you distribute those components in executable form, tell recipients how
to obtain the matching source, including any changes to the covered files.
