# Security

## Report a weakness

Report it privately through GitHub: [open the form](https://github.com/Invizo/invizocrm/security/advisories/new), or choose "Report a vulnerability" in the repository's Security tab. Say what you did, what happened and which release you used. Please do not open a public issue until a fix is out.

Try things on an installation of your own. Do not test on somebody else's, and do not look at data that is not yours.

## Which releases get fixes

Only the newest release. Until 1.0 there are no fixes for older ones, so update when a release names a security fix in the [changelog](CHANGELOG.md).

## What was checked

The code has tests that try to reach another workspace, open closed fields and send without consent. Nobody outside the project has reviewed its security yet.

## Your part

- Keep `.env` private and keep a copy in a safe place. It holds the keys to the database and to saved provider keys.
- Put HTTPS in front before anyone else signs in, and keep the ports of the database, Valkey and storage closed to the outside.
- Turn on two-step sign-in for admins.

What data leaves an installation, and when, is listed in [docs/data-flows.md](docs/data-flows.md).
