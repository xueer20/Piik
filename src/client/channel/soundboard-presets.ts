import applause from "../../../crates/server/src/sounds/applause.mp3?inline";
import duck from "../../../crates/server/src/sounds/duck.mp3?inline";
import bubble from "../../../crates/server/src/sounds/bubble.mp3?inline";
import cricket from "../../../crates/server/src/sounds/cricket.mp3?inline";
import bell from "../../../crates/server/src/sounds/bell.mp3?inline";
import spring from "../../../crates/server/src/sounds/spring.mp3?inline";
import laser from "../../../crates/server/src/sounds/laser.mp3?inline";
import horn from "../../../crates/server/src/sounds/horn.mp3?inline";

// Stable preset IDs from crates/server/src/soundboard.rs.
export const presets = new Map([
  ["e3b4a60e-28d9-4430-a6cf-207f06050100", applause],
  ["e3b4a60e-28d9-4430-a6cf-207f06050101", duck],
  ["e3b4a60e-28d9-4430-a6cf-207f06050102", bubble],
  ["e3b4a60e-28d9-4430-a6cf-207f06050103", cricket],
  ["e3b4a60e-28d9-4430-a6cf-207f06050104", bell],
  ["e3b4a60e-28d9-4430-a6cf-207f06050105", spring],
  ["e3b4a60e-28d9-4430-a6cf-207f06050106", laser],
  ["e3b4a60e-28d9-4430-a6cf-207f06050107", horn],
]);
