import { openDatabase } from './src/store/db.js';
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs';

// All refs that need loading (from previous check)
const needsLoading = ["2f18c8a4-c43f-11f0-a958-d15317ee7346","3220e24b-ffcd-11e5-8303-e67fda7f6b46","3220e24c-ffcd-11e5-8303-e67fda7f6b46","3220e24d-ffcd-11e5-8303-e67fda7f6b46","3220e24e-ffcd-11e5-8303-e67fda7f6b46","3220e24f-ffcd-11e5-8303-e67fda7f6b46","3220e250-ffcd-11e5-8303-e67fda7f6b46","3220e251-ffcd-11e5-8303-e67fda7f6b46","3220e252-ffcd-11e5-8303-e67fda7f6b46","3220e253-ffcd-11e5-8303-e67fda7f6b46","3220e256-ffcd-11e5-8303-e67fda7f6b46","3220e258-ffcd-11e5-8303-e67fda7f6b46","3220e259-ffcd-11e5-8303-e67fda7f6b46","3220e25a-ffcd-11e5-8303-e67fda7f6b46","3220e25b-ffcd-11e5-8303-e67fda7f6b46","32710596-78af-11f1-a36f-a7e21bf0c046","35ddd68c-b334-11f0-a958-d15317ee7346","36ae9e24-69c8-11ed-9611-84f1e8809c54","38f24ec4-69d7-11ed-9611-84f1e8809c54","3de19b8e-1861-11e6-8960-d901403dc345","40593438-0519-11ed-b988-7085c299da15","42fe1634-063f-11e7-2f99-00163ebf91ab","43368b7e-c088-11f0-a958-d15317ee7346","44d8dae6-6a9a-11ed-9611-84f1e8809c54","456dde5c-20e1-11e6-aab7-9f165767b845","4accdbb4-6f4f-11ed-9611-84f1e8809c54","50721300-5937-11ed-9611-84f1e8809c54","5247a2f6-6f46-11ed-9611-84f1e8809c54","5aee57c6-b31b-11f0-a958-d15317ee7346","5d84819a-69d6-11ed-9611-84f1e8809c54","6092cd8a-9a09-11e7-ac87-b95945751d47","60b11252-6a99-11ed-9611-84f1e8809c54","6fc5b5ec-549e-11ed-9611-84f1e8809c54","705b6c9c-0641-11e7-2f99-00163ebf91ab","72341f64-8156-11ed-9611-84f1e8809c54","7337f3ac-121f-11ed-9611-84f1e8809c54","772dd342-69d3-11ed-9611-84f1e8809c54","7f452f3e-ef96-11f0-9400-ad85010ae946","869ced2e-6d05-11ed-9611-84f1e8809c54","880c3b90-5632-11ed-9611-84f1e8809c54","8815bb7e-69d9-11ed-9611-84f1e8809c54","8bae14ae-b65f-11e6-ae96-e1cd02504545","8c63b0d0-588d-11ed-9611-84f1e8809c54","8eafcbaa-f868-11ed-bb06-8e955d21ad46","92cedfd4-6a9a-11ed-9611-84f1e8809c54","938ee6aa-4b86-11e7-870b-dc334a70f245","965d938a-69d6-11ed-9611-84f1e8809c54","9797763a-6938-11f0-a958-d15317ee7346","981f5512-058f-11e6-8303-e67fda7f6b46","9b5013f8-69d7-11ed-9611-84f1e8809c54","9b662ec2-5636-11ed-9611-84f1e8809c54","a1dd1500-eff5-11ed-bb06-8e955d21ad46","a2604850-c9fc-11e7-a2e4-cf8ece2f3f45","a39d043e-feca-11ed-bb06-8e955d21ad46","a41a28aa-fee9-11ed-bb06-8e955d21ad46","aad856ca-981f-11ed-9cb5-dac91ac36046","b0ba18ea-69cf-11ed-9611-84f1e8809c54","b23bf3aa-66c0-11e6-8c9b-f32e3f427d45","bc664682-7258-11ed-9611-84f1e8809c54","c36f91d2-6556-11e7-932c-b33126ff0546","c4dda678-4054-11ee-bb06-8e955d21ad46","c5f75f84-6a8c-11ed-9611-84f1e8809c54","d0b85128-47a4-11f1-9473-8ed713128e46","d0fa339c-6a97-11ed-9611-84f1e8809c54","d28333d6-69c4-11ed-9611-84f1e8809c54","d2b0d711-b638-11ea-8b34-831cbc7a2c46","d77ced82-d4eb-11e7-a7dc-e984bde67645","dcb73d3a-fa70-11e6-b63f-d6d199fe0d45","dcebb9d0-6a99-11ed-9611-84f1e8809c54","e000d598-69d5-11ed-9611-84f1e8809c54","e5a11d6a-e413-11ed-bb06-8e955d21ad46","e90b702e-0ab3-11ee-bb06-8e955d21ad46","eb04b8bc-4913-11f1-9473-8ed713128e46","ebf8297a-5632-11ed-9611-84f1e8809c54","ec994bb6-2763-11e6-aab7-9f165767b845","f2afd7fb-0712-11e8-acb3-820d969d5c46","f2afd7fc-0712-11e8-acb3-820d969d5c46","f7bcb0ec-8232-11ed-9611-84f1e8809c54","fa0ca9b0-5636-11ed-9611-84f1e8809c54","94ec0190-a2e8-11ec-aa46-9c5fc529bf46","461841f0-a2e8-11ec-aa46-9c5fc529bf46","c4d3c240-a2e7-11ec-aa46-9c5fc529bf46","1afcd368-eb8d-11eb-a51f-84872f593c46","22ab2edc-41fc-11e7-8937-abdef8fb0946","507282e5-e90d-11e4-80aa-206a8a1a5bb0","be2f04fa-b61a-11e6-9862-afdec152d845","bf46e8dd-afd9-11e6-87ab-cc972957f346","4635646c-9d08-11ee-bb06-8e955d21ad46","aae7417e-b619-11e6-9862-afdec152d845","ebafc656-472f-11ed-9611-84f1e8809c54","e2624702-a2ea-11ec-aa46-9c5fc529bf46","a53d6b38-d3a8-11ec-a4ca-83659de63346"];

console.log(`Total refs to process: ${needsLoading.length}`);

// Check which ones already have formula loaded
const db = openDatabase('data/oknaprofi.db');
const stmt = db.prepare('SELECT COUNT(*) as cnt FROM cat_formulas WHERE ref=? AND formula IS NOT NULL');

const stillNeedLoading = [];
for (const ref of needsLoading) {
  const result = stmt.get(ref);
  if (!result || result.cnt === 0) {
    stillNeedLoading.push(ref);
  }
}

console.log(`Refs still needing formula: ${stillNeedLoading.length}`);
db.close();

// Output the list for further processing
writeFileSync('data/remaining-formulas.json', JSON.stringify(stillNeedLoading, null, 2));
console.log('Saved remaining refs to data/remaining-formulas.json');
