## after

- Remove the `SETLOGGING_TOKEN` secret from GCP: remove it from the Cloud Run services of staging and production, then delete it in Secret Manager. The server code does not use it.
