import { getMarketBenchmarkSnapshot,saveMarketBenchmark } from './services/marketBenchmarkApi';
import { getAnimalSyncContext } from './services/animalRecordSyncSafety';
Object.assign(window,{marketFixture:{getMarketBenchmarkSnapshot,saveMarketBenchmark,getAnimalSyncContext}});
