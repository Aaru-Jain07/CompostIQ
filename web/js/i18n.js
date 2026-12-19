// CompostIQ i18n: one dictionary, t(key) with per-key English fallback, live re-render of [data-i18n] nodes,
// Noto font per script, Urdu RTL, speech language follows the selection. Every other visible string is auto-translated (autotr.js).
// Native review still advised for or / as / ml / pa / ur.
export const LANGS = [
  { c: 'en', n: 'English', sp: 'en-IN' }, { c: 'hi', n: 'हिन्दी', sp: 'hi-IN', f: 'Noto Sans Devanagari' },
  { c: 'mr', n: 'मराठी', sp: 'mr-IN', f: 'Noto Sans Devanagari' }, { c: 'bn', n: 'বাংলা', sp: 'bn-IN', f: 'Noto Sans Bengali' },
  { c: 'te', n: 'తెలుగు', sp: 'te-IN', f: 'Noto Sans Telugu' }, { c: 'ta', n: 'தமிழ்', sp: 'ta-IN', f: 'Noto Sans Tamil' },
  { c: 'gu', n: 'ગુજરાતી', sp: 'gu-IN', f: 'Noto Sans Gujarati' }, { c: 'ur', n: 'اردو', sp: 'ur-IN', f: 'Noto Nastaliq Urdu', rtl: true },
  { c: 'kn', n: 'ಕನ್ನಡ', sp: 'kn-IN', f: 'Noto Sans Kannada' }, { c: 'or', n: 'ଓଡ଼ିଆ', sp: 'or-IN', f: 'Noto Sans Oriya' },
  { c: 'ml', n: 'മലയാളം', sp: 'ml-IN', f: 'Noto Sans Malayalam' }, { c: 'pa', n: 'ਪੰਜਾਬੀ', sp: 'pa-IN', f: 'Noto Sans Gurmukhi' },
  { c: 'as', n: 'অসমীয়া', sp: 'as-IN', f: 'Noto Sans Bengali' },
];
export const NEEDS_REVIEW = ['or', 'as', 'ml', 'pa', 'ur'];

const EN = {
  nav_home: 'Home', nav_features: 'Features', nav_how: 'How it works', nav_faq: 'FAQ', nav_signin: 'Sign in',
  cta_start: 'Enter command centre', cta_demo: 'Try to overwater it', cta_op: 'Operator app',
  hero_kicker: 'AI + IoT smart dustbin · decentralised compost', hero_t1: 'Peel', hero_t2: 'to soil.', hero_t3: 'Proven.',
  hero_sub: 'CompostIQ turns a housing society\'s kitchen peels into inspected, traceable compost: a smart bin weighs and sorts every deposit, an ESP32 senses the drum every minute, stirring and watering run safely on their own, and every batch carries a passport from first peel to final sale.',
  ad_w1: 'PEELS', ad_w2: 'PILES', ad_w3: 'SMOKE', ad_w4: 'METHANE', ad_w5: 'SORTED', ad_w6: 'SENSED', ad_w7: 'STIRRED', ad_w8: 'RIPENED', ad_w9: 'SOLD', ad_w10: 'SOIL',
  ad_skip: 'Skip', ad_sound: 'Tap for sound',
  ad_stat1: 'kg of kitchen waste kept out of landfill', ad_stat2: 'sensor readings, every one stored', ad_stat3: 'audit blocks, hash-chained',
  act1_t: 'Mumbai buries its peels', act2_t: 'A bin that sorts and weighs', act3_t: 'Sensed every minute, stirred safely', act4_t: 'Ready only when a second person agrees', act5_t: 'Back to the soil — and paid for',
  si_title: 'Step into the compost yard', si_signin: 'Sign in', si_create: 'Create account', si_email: 'Email', si_password: 'Password',
  cc_overview: 'Overview', cc_units: 'Units', cc_sensors: 'Live sensors', cc_batches: 'Batches', cc_control: 'Control', cc_intake: 'Intake', cc_quality: 'Quality',
  cc_inventory: 'Inventory', cc_market: 'Marketplace', cc_impact: 'Impact', cc_fleet: 'Fleet map', cc_alerts: 'Alerts', cc_lab: 'Test lab', cc_audit: 'Audit', cc_settings: 'Settings',
  cc_ask: 'Ask VERMI — type or speak in any language',
  vermi_q: "Namaste! I'm VERMI, your compost robot. Shall I tell you which batch is closest to ready, or whether the drum needs water?",
  vermi_land: "Namaste! I'm VERMI. Want to see the drum live, or try to make CompostIQ overwater a pile?",
  lang_label: 'Language',
};

const T = {
  hi: { nav_home: 'होम', nav_features: 'विशेषताएँ', nav_how: 'कैसे काम करता है', nav_faq: 'सवाल-जवाब', nav_signin: 'साइन इन', cta_start: 'कमांड सेंटर खोलें', cta_demo: 'ज़्यादा पानी डालकर देखें', cta_op: 'ऑपरेटर ऐप',
    hero_kicker: 'एआई + आईओटी स्मार्ट डस्टबिन · विकेंद्रीकृत खाद', hero_t1: 'छिलके से', hero_t2: 'मिट्टी तक।', hero_t3: 'प्रमाण सहित।',
    hero_sub: 'CompostIQ हाउसिंग सोसाइटी के रसोई के छिलकों को जाँची-परखी, ट्रेस होने वाली खाद में बदलता है: स्मार्ट बिन हर जमा को तौलता और छाँटता है, ESP32 हर मिनट ड्रम को मापता है, हिलाना और पानी देना सुरक्षित रूप से अपने-आप होता है, और हर बैच के पास पहले छिलके से आख़िरी बिक्री तक का पासपोर्ट होता है।',
    ad_w1: 'छिलके', ad_w2: 'ढेर', ad_w3: 'धुआँ', ad_w4: 'मीथेन', ad_w5: 'छँटा', ad_w6: 'मापा', ad_w7: 'हिलाया', ad_w8: 'पकी', ad_w9: 'बिकी', ad_w10: 'मिट्टी',
    ad_skip: 'छोड़ें', ad_sound: 'आवाज़ के लिए टैप करें', ad_stat1: 'किलो रसोई कचरा लैंडफ़िल से बचा', ad_stat2: 'सेंसर रीडिंग, हर एक सुरक्षित', ad_stat3: 'ऑडिट ब्लॉक, हैश-श्रृंखला',
    act1_t: 'मुंबई अपने छिलके दफ़नाती है', act2_t: 'छाँटने और तौलने वाला बिन', act3_t: 'हर मिनट माप, सुरक्षित हिलाना', act4_t: 'तैयार तभी, जब दूसरा व्यक्ति सहमत हो', act5_t: 'वापस मिट्टी में — और भुगतान भी',
    si_title: 'कम्पोस्ट यार्ड में प्रवेश करें', si_signin: 'साइन इन', si_create: 'खाता बनाएँ', si_email: 'ईमेल', si_password: 'पासवर्ड',
    cc_overview: 'अवलोकन', cc_units: 'यूनिट', cc_sensors: 'लाइव सेंसर', cc_batches: 'बैच', cc_control: 'नियंत्रण', cc_intake: 'जमा', cc_quality: 'गुणवत्ता', cc_inventory: 'भंडार',
    cc_market: 'बाज़ार', cc_impact: 'प्रभाव', cc_fleet: 'नक्शा', cc_alerts: 'अलर्ट', cc_lab: 'टेस्ट लैब', cc_audit: 'ऑडिट', cc_settings: 'सेटिंग्स',
    cc_ask: 'वर्मी से पूछें — किसी भी भाषा में लिखें या बोलें', vermi_q: 'नमस्ते! मैं वर्मी हूँ, आपका खाद रोबोट। बताऊँ कौन-सा बैच तैयार होने के सबसे क़रीब है, या ड्रम को पानी चाहिए?',
    vermi_land: 'नमस्ते! मैं वर्मी हूँ। ड्रम लाइव देखना है, या CompostIQ से ज़्यादा पानी डलवाने की कोशिश करेंगे?', lang_label: 'भाषा' },
  mr: { nav_home: 'मुख्यपृष्ठ', nav_features: 'वैशिष्ट्ये', nav_how: 'कसे चालते', nav_faq: 'प्रश्नोत्तरे', nav_signin: 'साइन इन', cta_start: 'कमांड सेंटर उघडा', cta_demo: 'जास्त पाणी घालून पाहा', cta_op: 'ऑपरेटर ॲप',
    hero_kicker: 'एआय + आयओटी स्मार्ट डस्टबिन · विकेंद्रित खत', hero_t1: 'सालापासून', hero_t2: 'मातीपर्यंत.', hero_t3: 'पुराव्यासह.',
    hero_sub: 'CompostIQ गृहनिर्माण सोसायटीच्या स्वयंपाकघरातील सालींचे तपासलेल्या, मागोवा घेता येणाऱ्या खतात रूपांतर करते: स्मार्ट बिन प्रत्येक जमा वजन करून वेगळी करते, ESP32 दर मिनिटाला ड्रम मोजते, ढवळणे आणि पाणी देणे सुरक्षितपणे आपोआप होते, आणि प्रत्येक बॅचकडे पहिल्या सालीपासून शेवटच्या विक्रीपर्यंतचा पासपोर्ट असतो.',
    ad_w1: 'साली', ad_w2: 'ढीग', ad_w3: 'धूर', ad_w4: 'मिथेन', ad_w5: 'वेगळे', ad_w6: 'मोजले', ad_w7: 'ढवळले', ad_w8: 'पिकले', ad_w9: 'विकले', ad_w10: 'माती',
    ad_skip: 'वगळा', ad_sound: 'आवाजासाठी टॅप करा', ad_stat1: 'किलो स्वयंपाकघर कचरा कचराभूमीपासून वाचला', ad_stat2: 'सेन्सर नोंदी, प्रत्येक जतन', ad_stat3: 'ऑडिट ब्लॉक, हॅश-साखळी',
    act1_t: 'मुंबई आपल्या साली गाडते', act2_t: 'वेगळी करणारी, वजन करणारी बिन', act3_t: 'दर मिनिटाला मोजमाप, सुरक्षित ढवळणे', act4_t: 'दुसरी व्यक्ती सहमत झाल्यावरच तयार', act5_t: 'पुन्हा मातीत — आणि मोबदलाही',
    si_title: 'कंपोस्ट यार्डमध्ये या', si_signin: 'साइन इन', si_create: 'खाते तयार करा', si_email: 'ईमेल', si_password: 'पासवर्ड',
    cc_overview: 'आढावा', cc_units: 'युनिट', cc_sensors: 'लाइव्ह सेन्सर', cc_batches: 'बॅच', cc_control: 'नियंत्रण', cc_intake: 'जमा', cc_quality: 'गुणवत्ता', cc_inventory: 'साठा',
    cc_market: 'बाजार', cc_impact: 'परिणाम', cc_fleet: 'नकाशा', cc_alerts: 'सूचना', cc_lab: 'चाचणी प्रयोगशाळा', cc_audit: 'ऑडिट', cc_settings: 'सेटिंग्ज',
    cc_ask: 'व्हर्मीला विचारा — कोणत्याही भाषेत लिहा किंवा बोला', vermi_q: 'नमस्कार! मी व्हर्मी, तुमचा खत रोबोट. कोणती बॅच तयार होण्याच्या सर्वात जवळ आहे ते सांगू, की ड्रमला पाणी हवे आहे?',
    vermi_land: 'नमस्कार! मी व्हर्मी. ड्रम लाइव्ह पाहायचा आहे, की CompostIQ कडून जास्त पाणी घालून पाहायचे?', lang_label: 'भाषा' },
  bn: { nav_home: 'হোম', nav_features: 'বৈশিষ্ট্য', nav_how: 'কীভাবে কাজ করে', nav_faq: 'প্রশ্নোত্তর', nav_signin: 'সাইন ইন', cta_start: 'কমান্ড সেন্টার খুলুন',
    hero_t1: 'খোসা থেকে', hero_t2: 'মাটিতে।', hero_t3: 'প্রমাণসহ।', ad_w1: 'খোসা', ad_w2: 'স্তূপ', ad_w3: 'ধোঁয়া', ad_w4: 'মিথেন', ad_w5: 'বাছাই', ad_w6: 'মাপা', ad_w7: 'নাড়া', ad_w8: 'পাকা', ad_w9: 'বিক্রি', ad_w10: 'মাটি',
    ad_skip: 'এড়িয়ে যান', ad_sound: 'শব্দের জন্য ট্যাপ করুন', si_signin: 'সাইন ইন', si_create: 'অ্যাকাউন্ট তৈরি করুন', lang_label: 'ভাষা' },
  te: { nav_home: 'హోమ్', nav_features: 'ఫీచర్లు', nav_how: 'ఎలా పనిచేస్తుంది', nav_faq: 'ప్రశ్నలు', nav_signin: 'సైన్ ఇన్', cta_start: 'కమాండ్ సెంటర్ తెరవండి',
    hero_t1: 'తొక్క నుండి', hero_t2: 'మట్టికి.', hero_t3: 'రుజువుతో.', ad_w1: 'తొక్కలు', ad_w2: 'కుప్పలు', ad_w3: 'పొగ', ad_w4: 'మీథేన్', ad_w5: 'వేరు చేసి', ad_w6: 'కొలిచి', ad_w7: 'కలిపి', ad_w8: 'పక్వం', ad_w9: 'అమ్మకం', ad_w10: 'మట్టి',
    ad_skip: 'దాటవేయి', ad_sound: 'శబ్దం కోసం నొక్కండి', si_signin: 'సైన్ ఇన్', si_create: 'ఖాతా సృష్టించండి', lang_label: 'భాష' },
  ta: { nav_home: 'முகப்பு', nav_features: 'அம்சங்கள்', nav_how: 'எப்படி வேலை செய்கிறது', nav_faq: 'கேள்விகள்', nav_signin: 'உள்நுழை', cta_start: 'கட்டளை மையத்தைத் திற',
    hero_t1: 'தோலிலிருந்து', hero_t2: 'மண்ணுக்கு.', hero_t3: 'சான்றுடன்.', ad_w1: 'தோல்கள்', ad_w2: 'குவியல்', ad_w3: 'புகை', ad_w4: 'மீத்தேன்', ad_w5: 'பிரித்து', ad_w6: 'அளந்து', ad_w7: 'கிளறி', ad_w8: 'பக்குவம்', ad_w9: 'விற்பனை', ad_w10: 'மண்',
    ad_skip: 'தவிர்', ad_sound: 'ஒலிக்குத் தட்டவும்', si_signin: 'உள்நுழை', si_create: 'கணக்கு உருவாக்கு', lang_label: 'மொழி' },
  gu: { nav_home: 'હોમ', nav_features: 'વિશેષતાઓ', nav_how: 'કેવી રીતે કામ કરે છે', nav_faq: 'પ્રશ્નો', nav_signin: 'સાઇન ઇન', cta_start: 'કમાન્ડ સેન્ટર ખોલો',
    hero_t1: 'છાલથી', hero_t2: 'માટી સુધી.', hero_t3: 'પુરાવા સાથે.', ad_w1: 'છાલ', ad_w2: 'ઢગલા', ad_w3: 'ધુમાડો', ad_w4: 'મિથેન', ad_w5: 'અલગ', ad_w6: 'માપ્યું', ad_w7: 'હલાવ્યું', ad_w8: 'પાક્યું', ad_w9: 'વેચાયું', ad_w10: 'માટી',
    ad_skip: 'છોડો', ad_sound: 'અવાજ માટે ટૅપ કરો', si_signin: 'સાઇન ઇન', si_create: 'ખાતું બનાવો', lang_label: 'ભાષા' },
  ur: { nav_home: 'ہوم', nav_features: 'خصوصیات', nav_how: 'یہ کیسے کام کرتا ہے', nav_faq: 'سوالات', nav_signin: 'سائن ان', cta_start: 'کمانڈ سینٹر کھولیں',
    hero_t1: 'چھلکے سے', hero_t2: 'مٹی تک۔', hero_t3: 'ثبوت کے ساتھ۔', ad_w1: 'چھلکے', ad_w2: 'ڈھیر', ad_w3: 'دھواں', ad_w4: 'میتھین', ad_w5: 'چھانٹا', ad_w6: 'ناپا', ad_w7: 'ہلایا', ad_w8: 'پکی', ad_w9: 'بکی', ad_w10: 'مٹی',
    ad_skip: 'چھوڑیں', ad_sound: 'آواز کے لیے ٹیپ کریں', si_signin: 'سائن ان', si_create: 'اکاؤنٹ بنائیں', lang_label: 'زبان' },
  kn: { nav_home: 'ಮುಖಪುಟ', nav_features: 'ವೈಶಿಷ್ಟ್ಯಗಳು', nav_how: 'ಹೇಗೆ ಕೆಲಸ ಮಾಡುತ್ತದೆ', nav_faq: 'ಪ್ರಶ್ನೆಗಳು', nav_signin: 'ಸೈನ್ ಇನ್', cta_start: 'ಕಮಾಂಡ್ ಸೆಂಟರ್ ತೆರೆಯಿರಿ',
    hero_t1: 'ಸಿಪ್ಪೆಯಿಂದ', hero_t2: 'ಮಣ್ಣಿಗೆ.', hero_t3: 'ಸಾಕ್ಷ್ಯದೊಂದಿಗೆ.', ad_w1: 'ಸಿಪ್ಪೆಗಳು', ad_w2: 'ರಾಶಿಗಳು', ad_w3: 'ಹೊಗೆ', ad_w4: 'ಮೀಥೇನ್', ad_w5: 'ಬೇರ್ಪಡಿಸಿ', ad_w6: 'ಅಳೆದು', ad_w7: 'ಕಲಕಿ', ad_w8: 'ಹದ', ad_w9: 'ಮಾರಾಟ', ad_w10: 'ಮಣ್ಣು',
    ad_skip: 'ಬಿಟ್ಟುಬಿಡಿ', ad_sound: 'ಧ್ವನಿಗಾಗಿ ಟ್ಯಾಪ್ ಮಾಡಿ', si_signin: 'ಸೈನ್ ಇನ್', si_create: 'ಖಾತೆ ರಚಿಸಿ', lang_label: 'ಭಾಷೆ' },
  or: { nav_home: 'ମୂଳପୃଷ୍ଠା', nav_features: 'ବୈଶିଷ୍ଟ୍ୟ', nav_how: 'କିପରି କାମ କରେ', nav_faq: 'ପ୍ରଶ୍ନୋତ୍ତର', nav_signin: 'ସାଇନ୍ ଇନ୍', cta_start: 'କମାଣ୍ଡ ସେଣ୍ଟର ଖୋଲନ୍ତୁ',
    hero_t1: 'ଚୋପାରୁ', hero_t2: 'ମାଟିକୁ।', hero_t3: 'ପ୍ରମାଣ ସହ।', ad_w1: 'ଚୋପା', ad_w2: 'ଗଦା', ad_w3: 'ଧୂଆଁ', ad_w4: 'ମିଥେନ', ad_w5: 'ଅଲଗା', ad_w6: 'ମାପିଲା', ad_w7: 'ଘାଣ୍ଟିଲା', ad_w8: 'ପାଚିଲା', ad_w9: 'ବିକ୍ରି', ad_w10: 'ମାଟି',
    ad_skip: 'ଛାଡନ୍ତୁ', ad_sound: 'ଶବ୍ଦ ପାଇଁ ଟ୍ୟାପ୍ କରନ୍ତୁ', si_signin: 'ସାଇନ୍ ଇନ୍', si_create: 'ଖାତା ତିଆରି କରନ୍ତୁ', lang_label: 'ଭାଷା' },
  ml: { nav_home: 'ഹോം', nav_features: 'സവിശേഷതകൾ', nav_how: 'എങ്ങനെ പ്രവർത്തിക്കുന്നു', nav_faq: 'ചോദ്യങ്ങൾ', nav_signin: 'സൈൻ ഇൻ', cta_start: 'കമാൻഡ് സെന്റർ തുറക്കുക',
    hero_t1: 'തൊലിയിൽ നിന്ന്', hero_t2: 'മണ്ണിലേക്ക്.', hero_t3: 'തെളിവോടെ.', ad_w1: 'തൊലികൾ', ad_w2: 'കൂമ്പാരം', ad_w3: 'പുക', ad_w4: 'മീഥേൻ', ad_w5: 'വേർതിരിച്ചു', ad_w6: 'അളന്നു', ad_w7: 'ഇളക്കി', ad_w8: 'പാകമായി', ad_w9: 'വിറ്റു', ad_w10: 'മണ്ണ്',
    ad_skip: 'ഒഴിവാക്കുക', ad_sound: 'ശബ്ദത്തിനായി ടാപ്പ് ചെയ്യുക', si_signin: 'സൈൻ ഇൻ', si_create: 'അക്കൗണ്ട് സൃഷ്ടിക്കുക', lang_label: 'ഭാഷ' },
  pa: { nav_home: 'ਹੋਮ', nav_features: 'ਵਿਸ਼ੇਸ਼ਤਾਵਾਂ', nav_how: 'ਕਿਵੇਂ ਕੰਮ ਕਰਦਾ ਹੈ', nav_faq: 'ਸਵਾਲ', nav_signin: 'ਸਾਈਨ ਇਨ', cta_start: 'ਕਮਾਂਡ ਸੈਂਟਰ ਖੋਲ੍ਹੋ',
    hero_t1: 'ਛਿਲਕੇ ਤੋਂ', hero_t2: 'ਮਿੱਟੀ ਤੱਕ।', hero_t3: 'ਸਬੂਤ ਸਮੇਤ।', ad_w1: 'ਛਿਲਕੇ', ad_w2: 'ਢੇਰ', ad_w3: 'ਧੂੰਆਂ', ad_w4: 'ਮੀਥੇਨ', ad_w5: 'ਛਾਂਟਿਆ', ad_w6: 'ਮਾਪਿਆ', ad_w7: 'ਹਿਲਾਇਆ', ad_w8: 'ਪੱਕੀ', ad_w9: 'ਵਿਕੀ', ad_w10: 'ਮਿੱਟੀ',
    ad_skip: 'ਛੱਡੋ', ad_sound: 'ਆਵਾਜ਼ ਲਈ ਟੈਪ ਕਰੋ', si_signin: 'ਸਾਈਨ ਇਨ', si_create: 'ਖਾਤਾ ਬਣਾਓ', lang_label: 'ਭਾਸ਼ਾ' },
  as: { nav_home: 'গৃহপৃষ্ঠা', nav_features: 'বৈশিষ্ট্য', nav_how: 'কেনেকৈ কাম কৰে', nav_faq: 'প্ৰশ্নোত্তৰ', nav_signin: 'ছাইন ইন', cta_start: 'কমাণ্ড চেণ্টাৰ খোলক',
    hero_t1: 'বাকলিৰ পৰা', hero_t2: 'মাটিলৈ।', hero_t3: 'প্ৰমাণসহ।', ad_w1: 'বাকলি', ad_w2: 'দ’ম', ad_w3: 'ধোঁৱা', ad_w4: 'মিথেন', ad_w5: 'বাছনি', ad_w6: 'জোখা', ad_w7: 'লৰোৱা', ad_w8: 'পকা', ad_w9: 'বিক্ৰী', ad_w10: 'মাটি',
    ad_skip: 'এৰক', ad_sound: 'শব্দৰ বাবে টিপক', si_signin: 'ছাইন ইন', si_create: 'একাউণ্ট সৃষ্টি কৰক', lang_label: 'ভাষা' },
};

let cur = 'en';
try { cur = localStorage.getItem('compostiq_lang') || 'en'; } catch (e) {}
const listeners = new Set();
const loadedFonts = new Set();

export const lang = () => cur;
export const langInfo = (c = cur) => LANGS.find(l => l.c === c) || LANGS[0];
export function t(key) { return (T[cur] && T[cur][key]) || EN[key] || key; }

function loadFont(info) {
  if (!info.f || loadedFonts.has(info.f)) return;
  loadedFonts.add(info.f);
  const l = document.createElement('link');
  l.rel = 'stylesheet';
  l.href = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(info.f)}:wght@400;600;700&display=swap`;
  document.head.appendChild(l);
}

export function apply(root = document) {
  const info = langInfo();
  loadFont(info);
  document.documentElement.lang = cur;
  document.documentElement.dir = info.rtl ? 'rtl' : 'ltr';
  document.documentElement.style.setProperty('--f-d', `'Unbounded','Space Grotesk',${info.f ? `'${info.f}',` : ''}'Noto Sans',system-ui,sans-serif`);
  root.querySelectorAll('[data-i18n]').forEach(n => { n.textContent = t(n.dataset.i18n); });
  root.querySelectorAll('[data-i18n-ph]').forEach(n => { n.placeholder = t(n.dataset.i18nPh); });
}

export function setLang(c) {
  cur = LANGS.some(l => l.c === c) ? c : 'en';
  try { localStorage.setItem('compostiq_lang', cur); } catch (e) {}
  apply();
  listeners.forEach(fn => fn(cur));
  whole();
}
// every other visible string on the page follows the language too (auto-translation, cached)
const AT = typeof document !== 'undefined' ? import('./autotr.js').catch(() => null) : Promise.resolve(null);   // loaded up front so a busy page never delays it
function whole() { AT.then(m => m && m.autoTranslate(cur)); }
if (typeof document !== 'undefined') {
  const go = () => { if (cur !== 'en') setTimeout(whole, 400); };
  document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', go) : go();
}
export const onLang = fn => listeners.add(fn);

export function langSelect(cls = 'lang') {
  const s = document.createElement('select');
  s.className = cls;
  s.setAttribute('aria-label', 'Choose a language'); s.setAttribute('translate', 'no');
  LANGS.forEach(l => { const o = document.createElement('option'); o.value = l.c; o.textContent = l.n; s.appendChild(o); });
  s.value = cur;
  s.addEventListener('change', () => setLang(s.value));
  onLang(c => { s.value = c; });
  return s;
}
