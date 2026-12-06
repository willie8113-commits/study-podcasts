# Study Podcasts (phone page)

A small web page for listening on an Android phone to the study podcasts that the Study Podcast Studio app (on the PC)
uploads to Google Drive. It shows the script alongside the audio, highlights the line being read, jumps to any line
you tap, and skips by line or by part, also from the lock screen. Podcasts are saved on the phone and play offline.
It also shows each podcast's quiz, and keeps the answers in step with the PC app through a small file on Drive.

It signs in with Google and asks only for `drive.file` access: it can see only the files the PC app uploaded, never
the rest of the Drive. Nothing is sent anywhere else; the audio and scripts stay on Google Drive and the phone.

`config.js` holds the page's Google OAuth client ID ("Web application" client, in the same Google Cloud project as
the PC app). A client ID is not a secret.
