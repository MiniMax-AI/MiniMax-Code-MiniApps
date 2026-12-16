export const MAX_ZONES = 6;

export const DEFAULT_ZONES = ['beijing', 'newyork'];

export const CATALOG = [
  { id: 'beijing', city: '北京', en: 'Beijing, China', timeZone: 'Asia/Shanghai', mark: '京' },
  { id: 'newyork', city: '纽约', en: 'New York, USA', timeZone: 'America/New_York', mark: '纽' },
  { id: 'losangeles', city: '洛杉矶', en: 'Los Angeles, USA', timeZone: 'America/Los_Angeles', mark: '洛' },
  { id: 'chicago', city: '芝加哥', en: 'Chicago, USA', timeZone: 'America/Chicago', mark: '芝' },
  { id: 'toronto', city: '多伦多', en: 'Toronto, Canada', timeZone: 'America/Toronto', mark: '多' },
  { id: 'vancouver', city: '温哥华', en: 'Vancouver, Canada', timeZone: 'America/Vancouver', mark: '温' },
  { id: 'mexicocity', city: '墨西哥城', en: 'Mexico City, Mexico', timeZone: 'America/Mexico_City', mark: '墨' },
  { id: 'saopaulo', city: '圣保罗', en: 'São Paulo, Brazil', timeZone: 'America/Sao_Paulo', mark: '圣' },
  { id: 'buenosaires', city: '布宜诺斯艾利斯', en: 'Buenos Aires, Argentina', timeZone: 'America/Argentina/Buenos_Aires', mark: '布' },
  { id: 'london', city: '伦敦', en: 'London, UK', timeZone: 'Europe/London', mark: '伦' },
  { id: 'paris', city: '巴黎', en: 'Paris, France', timeZone: 'Europe/Paris', mark: '巴' },
  { id: 'berlin', city: '柏林', en: 'Berlin, Germany', timeZone: 'Europe/Berlin', mark: '柏' },
  { id: 'madrid', city: '马德里', en: 'Madrid, Spain', timeZone: 'Europe/Madrid', mark: '马' },
  { id: 'rome', city: '罗马', en: 'Rome, Italy', timeZone: 'Europe/Rome', mark: '罗' },
  { id: 'moscow', city: '莫斯科', en: 'Moscow, Russia', timeZone: 'Europe/Moscow', mark: '莫' },
  { id: 'istanbul', city: '伊斯坦布尔', en: 'Istanbul, Türkiye', timeZone: 'Europe/Istanbul', mark: '伊' },
  { id: 'cairo', city: '开罗', en: 'Cairo, Egypt', timeZone: 'Africa/Cairo', mark: '开' },
  { id: 'johannesburg', city: '约翰内斯堡', en: 'Johannesburg, South Africa', timeZone: 'Africa/Johannesburg', mark: '约' },
  { id: 'lagos', city: '拉各斯', en: 'Lagos, Nigeria', timeZone: 'Africa/Lagos', mark: '拉' },
  { id: 'nairobi', city: '内罗毕', en: 'Nairobi, Kenya', timeZone: 'Africa/Nairobi', mark: '内' },
  { id: 'dubai', city: '迪拜', en: 'Dubai, UAE', timeZone: 'Asia/Dubai', mark: '迪' },
  { id: 'mumbai', city: '孟买', en: 'Mumbai, India', timeZone: 'Asia/Kolkata', mark: '孟' },
  { id: 'singapore', city: '新加坡', en: 'Singapore', timeZone: 'Asia/Singapore', mark: '新' },
  { id: 'bangkok', city: '曼谷', en: 'Bangkok, Thailand', timeZone: 'Asia/Bangkok', mark: '曼' },
  { id: 'jakarta', city: '雅加达', en: 'Jakarta, Indonesia', timeZone: 'Asia/Jakarta', mark: '雅' },
  { id: 'hongkong', city: '香港', en: 'Hong Kong, China', timeZone: 'Asia/Hong_Kong', mark: '港' },
  { id: 'taipei', city: '台北', en: 'Taipei, China', timeZone: 'Asia/Taipei', mark: '台' },
  { id: 'seoul', city: '首尔', en: 'Seoul, South Korea', timeZone: 'Asia/Seoul', mark: '首' },
  { id: 'tokyo', city: '东京', en: 'Tokyo, Japan', timeZone: 'Asia/Tokyo', mark: '东' },
  { id: 'sydney', city: '悉尼', en: 'Sydney, Australia', timeZone: 'Australia/Sydney', mark: '悉' },
  { id: 'melbourne', city: '墨尔本', en: 'Melbourne, Australia', timeZone: 'Australia/Melbourne', mark: '墨' },
  { id: 'auckland', city: '奥克兰', en: 'Auckland, New Zealand', timeZone: 'Pacific/Auckland', mark: '奥' }
];

export const CATALOG_BY_ID = new Map(CATALOG.map((item) => [item.id, item]));
