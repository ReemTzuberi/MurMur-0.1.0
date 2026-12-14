# Contributing to Murmur

Thanks for wanting to help! Bug reports, ideas and pull requests are all welcome.

## Reporting a bug
Open an issue with:
- what you did, what you expected, and what happened instead
- your Windows version and whether you have a graphics card
- the end of the log file: `%APPDATA%\app.murmur.desktop\murmur.log`

## Suggesting a feature
Open an issue describing the problem it solves. Screenshots or a short video help a lot.

## Sending a pull request
1. Fork the repo and make a branch: `git checkout -b my-change`
2. Build and run it: see "Build from source" in the README.
3. Keep the change focused on one thing.
4. Make sure the tests pass:
   - `cd src-tauri && cargo test --lib`
   - `cd e2e && npx playwright test`
5. Add or update a test when you fix a bug or add a feature.
6. Open the pull request and explain what changed and why.

## Ground rules
- Murmur is local-first: don't send the user's voice, camera or personal data anywhere without a clear opt-in.
- Be kind in issues and reviews.

By contributing, you agree that your contributions are licensed under the MIT license.
