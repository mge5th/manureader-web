# ManuReader (web)

Listen to your manuscript chapter by chapter, highlight the text as it's read, and leave notes by voice or by typing. It runs in Safari on iPhone. Add it to your Home Screen to use it like an app.

**Open it:** https://mge5th.github.io/manureader-web/ and then choose Safari › Share › **Add to Home Screen**.

- **Upload** Word (.docx), PDF, text, Markdown, RTF or HTML, or paste text. Chapters are detected from headings.
- **Voice commands:** "read chapter three", "take a note: …", "start a note … end note", "read my notes", "next chapter", "pause", "faster" and more. Tap the mic for one command, or turn on the ear for hands-free listening.
- **Comment by touch:** tap a paragraph, or select words, and choose *Comment*.
- **Download** the manuscript with your notes as Word comments (.docx), your notes only (.docx or .md), or a full backup (.json). Upload the backup again to restore it.

Your documents and notes stay on your device and are never uploaded anywhere.

**iPhone limits:**
- Reading stops if the screen locks or you switch apps, so the app keeps the screen awake while it reads.
- Voice commands need Siri turned on.

Run locally with `python3 -m http.server`. Run the tests with `npm test`.
