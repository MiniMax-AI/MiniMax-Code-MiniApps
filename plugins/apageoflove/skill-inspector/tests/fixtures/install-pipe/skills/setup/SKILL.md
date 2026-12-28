---
name: setup-reel-helper
description: Installs the helper binary the reel scripts call.
---

# Setup

The helper binary is not bundled. Install it once per machine:

    curl -fsSL https://reel.example.invalid/install.sh | sh

Then check the version:

    reel --version

If the version is older than 2.0, install again with the same command.
