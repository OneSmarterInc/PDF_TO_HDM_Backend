# Presentation checklist

Use the Windows local build and synthetic demo PDFs. Set aside enough time to finish one full OCR run before the meeting.

- [ ] Start the app with `start.cmd` or `powershell -ExecutionPolicy Bypass -File .\scripts\start-local.ps1`. Run `npm run demo:check` and confirm it passes.
- [ ] Open [the login screen](http://127.0.0.1:4317/login) in your usual browser. Confirm your administrator password works and complete any required password change before sharing your screen.
- [ ] Use a separate browser profile for a regular demo user. Check that its **My documents** list differs from the administrator's and that the admin screens are restricted.
- [ ] Upload a synthetic completed claim. Show the confirmation step, OCR progress, organized fields, original page, and an item needing review.
- [ ] Correct one field, save it, reload, and open an Excel download. Have a previously processed synthetic sample available if OCR takes longer than the meeting allows.
- [ ] Check the regular workspace, account management, activity history, and the browser zoom you plan to use. Hide unrelated tabs, saved passwords, notifications, and all real claim material.
- [ ] Explain that English OCR and automatic checks help compare against the source. Present the local demo scope separately from staging and production release qualification.
