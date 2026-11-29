import { Resend } from 'resend';

// Resend contact property that holds the country a shopper wants shipping to (for example 'DE').
const COUNTRY_PROPERTY = 'shipping_country';

/**
 * Adds an email to the Resend mailing list. The optional `country` (ISO 3166-1
 * alpha-2) comes from the shipping waitlist and is saved on the contact.
 */
export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const { email: emailInput, country: countryInput } = req.body || {};
  const email = typeof emailInput === 'string' ? emailInput.trim() : '';

  if (!email.includes('@') || email.length > 254) {
    return res.status(400).json({ error: 'Valid email is required' });
  }

  let country = null;
  if (countryInput !== undefined && countryInput !== null && countryInput !== '') {
    country = String(countryInput).trim().toUpperCase();
    if (!/^[A-Z]{2}$/.test(country)) return res.status(400).json({ error: 'Valid country is required' });
  }

  try {
    const audienceId = process.env.RESEND_AUDIENCE_ID;

    // We promise to email these people, so never report success unless they are on the list.
    if (!process.env.RESEND_API_KEY || !audienceId || audienceId === 'your_resend_audience_id_here') {
      console.error('Mailing list is not configured: set RESEND_API_KEY and RESEND_AUDIENCE_ID');
      return res.status(503).json({ error: 'Our mailing list is unavailable right now. Please try again later.' });
    }

    const resend = new Resend(process.env.RESEND_API_KEY);

    const { error: contactError } = await resend.contacts.create({
      audienceId,
      email,
      unsubscribed: false,
    });

    if (contactError && !/already exists/i.test(contactError.message || '')) {
      console.error('Failed creating contact:', contactError);
      if (contactError.name === 'validation_error') {
        return res.status(400).json({ error: 'Please check your email address and try again.' });
      }
      return res.status(502).json({ error: 'We couldn’t add you to the list. Please try again.' });
    }

    if (country) await saveCountry(resend, email, country);

    return res.status(200).json({ message: 'Subscribed successfully' });
  } catch (error) {
    console.error('Error subscribing:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
}

/**
 * Resend accepts an update with an undefined property (200) but doesn't save it,
 * so make sure the property exists first. A failure here is only logged: the
 * person is already on the list.
 */
async function saveCountry(resend, email, country) {
  try {
    const { data, error: listError } = await resend.contactProperties.list({ limit: 100 });
    if (listError) console.error('Failed listing contact properties:', listError);
    if (!data?.data?.some((property) => property.key === COUNTRY_PROPERTY)) {
      const { error } = await resend.contactProperties.create({ key: COUNTRY_PROPERTY, type: 'string' });
      if (error) console.error('Failed creating the country property:', error);
    }
    const { error } = await resend.contacts.update({ email, properties: { [COUNTRY_PROPERTY]: country } });
    if (error) console.error(`Failed saving shipping country ${country}:`, error);
  } catch (error) {
    console.error(`Failed saving shipping country ${country}:`, error);
  }
}
