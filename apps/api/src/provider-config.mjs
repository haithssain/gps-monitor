const providers = {
  maps: ['mapbox', 'google'],
  sms: ['twilio', 'sinch'],
  email: ['aws-ses', 'postmark'],
  payments: ['stripe', 'moneris'],
  connectivity: ['kore', 'bell', 'telus', 'rogers'],
};

const environmentKeys = {
  maps: 'MAPS_PROVIDER',
  sms: 'SMS_PROVIDER',
  email: 'EMAIL_PROVIDER',
  payments: 'PAYMENT_PROVIDER',
  connectivity: 'CONNECTIVITY_PROVIDER',
};

export function readProviderConfig(environment = process.env) {
  return Object.fromEntries(
    Object.entries(environmentKeys).map(([category, variable]) => {
      const selected = environment[variable]?.trim().toLowerCase() || null;
      if (selected && !providers[category].includes(selected)) {
        throw new Error(`${variable} must be one of: ${providers[category].join(', ')}`);
      }
      return [category, selected];
    }),
  );
}

export function validateDataRegion(region) {
  if (typeof region !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(region)) {
    throw new Error('DATA_REGION must be a non-empty lowercase cloud region identifier');
  }
  return region;
}
