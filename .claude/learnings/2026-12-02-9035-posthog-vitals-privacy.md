# #9035 · PostHog tilføjede identitet efter payloaden

En begrænset Web Vitals-payload kunne stadig blive sendt med konto- eller klient-id og sessions-id fra SDK'et. Med den identificerede klient kunne hændelsen derfor knyttes til en spiller.

Browserens Web Vitals-afsendelse til PostHog blev fjernet, og klienten afviser det gamle event ved netværksgrænsen. Regressionstesten læser det faktiske SDK-batch med syntetiske identitetsfelter og kræver samtidig, at et almindeligt kontrolevent når frem.
