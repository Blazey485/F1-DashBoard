import { useState, useEffect } from "react";

// i give valueOrDash to every key i am importing so if its empty it returns - if there is no data there
const valueOrDash = (value) =>
	value === null || value === undefined || value === ""
		? "—"
		: value;

//grabs both shapes the api might send (string or num)
// if it is a string i return it straight away, otherwise i dig into .Value, then valueOrDash tidies it up for the table
const getGapValue = (driver) => {
	const gap = driver?.GapToLeader;

	if (typeof gap === "string") return gap;
	return gap?.Value;
};

// this decides what session name to show in the header, it uses Name if the api sent one and falls back to Type

const getSessionLabel = (session) => {
	const { Name, Type } = session ?? {};

	if (Name) return Name;
	return valueOrDash(Type);
};

// F1 sends one "Qualifying" session for Q1, Q2 and Q3, so "Qualifying 2" is never in the API.
// Every driver has a BestLapTimes array where index 0 = Q1, 1 = Q2 and 2 = Q3.
// KnockedOut drivers pile up as segments finish, which covers the gap before anyone sets a lap in the new segment.
const getQualifyingSegment = (lines, session) => {
	const label = getSessionLabel(session).toLowerCase();

	// sprint qualifying / shootout only has one segment, so there is no Q2 to show
	if (!label.includes("qualifying") || label.includes("sprint"))
		return null;

	const drivers = Object.entries(lines ?? {}).filter(
		([number]) => number !== "_kf"
	);

	const hasLapIn = (segment) =>
		drivers.some(
			([, driver]) => driver?.BestLapTimes?.[segment]?.Value
		);

	if (hasLapIn(2)) return 3;
	if (hasLapIn(1)) return 2;

	// right after a segment ends there are no laps in the next slot yet,
	// so the number of eliminated drivers tells us where we are
	const knockedOut = drivers.filter(
		([, driver]) => driver?.KnockedOut
	).length;
	if (knockedOut >= 10) return 3;
	if (knockedOut > 0) return 2;

	return 1;
};

// this turns the long session name into a short badge like SQ, SPR, Q2, RACE so it fits next to the title
// the order matters here, "sprint shootout" must be checked before "sprint" or it would wrongly become SPR
const getSessionCode = (label, segment) => {
	const text = label.toLowerCase();

	if (
		text.includes("sprint shootout") ||
		text.includes("sprint qualifying")
	)
		return "SQ";
	if (text.includes("sprint")) return "SPR";
	if (text.includes("qualifying"))
		return segment ? `Q${segment}` : "QUALI";
	if (text.includes("race")) return "RACE";

	//some regex thing that passed the code review thats all ngl no diea what this even is
	const practice = text.match(/practice\s*(\d)/);
	if (practice) return `FP${practice[1]}`;

	const namedPractice = text.match(
		/(first|second|third)\s+practice/
	);
	const practiceWords = {
		first: "1",
		second: "2",
		third: "3"
	};
	if (namedPractice)
		return `FP${practiceWords[namedPractice[1]]}`;

	return null;
};

// sector times look like "35.384" but can also be "1:05.384", so normalise to seconds
const parseTime = (value) => {
	if (typeof value !== "string" || value === "") return null;
	const parts = value.split(":");
	const seconds =
		parts.length > 1
			? Number(parts[0]) * 60 + Number(parts[1])
			: Number(parts[0]);
	return Number.isFinite(seconds) ? seconds : null;
};

// Sectors can arrive as an array or as an object keyed by index after the live server
// merges delta messages, so Object.values works for both shapes.
// Value is the current best split; when it is empty we show the last recorded one.
const getSectorTimes = (driver) =>
	Object.values(driver?.Sectors ?? {}).map((sector) => {
		const value = sector?.Value || sector?.PreviousValue;
		const seconds = parseTime(value);
		const previous = parseTime(sector?.PreviousValue);

		return {
			value: valueOrDash(value),
			seconds,
			overallFastest: Boolean(sector?.OverallFastest),
			personalFastest:
				Boolean(sector?.PersonalFastest) ||
				(seconds !== null &&
					previous !== null &&
					seconds < previous)
		};
	});

// in qualifying, BestLapTimes is keyed by segment: 0 = Q1, 1 = Q2, 2 = Q3.
// a driver without a lap in the active segment only has old splits, so they are skipped.
const hasLapInSegment = (driver, segment) =>
	!segment || Boolean(driver?.BestLapTimes?.[segment - 1]?.Value);

// the newest segment a driver set a lap in, used to label a sector holder's session
const getLapSegment = (driver) => {
	const times = driver?.BestLapTimes ?? {};

	for (let index = 2; index >= 0; index -= 1) {
		if (times[index]?.Value)
			return { segment: index + 1, lap: times[index].Lap };
	}

	return { segment: null, lap: null };
};

// fastest and slowest split per sector number, across drivers in the active segment
const getSectorStats = (lines, segment) => {
	const stats = [];

	for (const [racingNumber, driver] of Object.entries(lines ?? {})) {
		if (!driver?.Sectors || !hasLapInSegment(driver, segment))
			continue;

		const lapInfo = getLapSegment(driver);

		getSectorTimes(driver).forEach((sector, index) => {
			if (sector.seconds === null) return;

			const current = stats[index] ?? {
				fastest: null,
				slowest: null,
				leader: null
			};
			if (
				current.fastest === null ||
				sector.seconds < current.fastest
			) {
				current.fastest = sector.seconds;
				current.leader = {
					name: driver.LastName ?? driver.Tla ?? racingNumber,
					tla: driver.Tla,
					value: sector.value,
					segment: lapInfo.segment,
					lap: lapInfo.lap
				};
			}
			if (
				current.slowest === null ||
				sector.seconds > current.slowest
			)
				current.slowest = sector.seconds;

			stats[index] = current;
		});
	}

	return stats;
};

// solid timing-tower colours: purple overall fastest, green personal best, yellow everything else
const SECTOR_TONES = {
	fastest: {
		text: "font-bold text-white",
		box: "border-purple-400 bg-purple-600"
	},
	personal: {
		text: "font-bold text-white",
		box: "border-green-400 bg-green-600"
	},
	slow: {
		text: "font-bold text-zinc-950",
		box: "border-yellow-400 bg-yellow-400"
	},
	normal: {
		text: "text-zinc-200",
		box: "border-zinc-800 bg-zinc-900"
	}
};

const getSectorTone = (sector, stats) => {
	if (sector.seconds === null || !stats) return "normal";
	if (sector.overallFastest || sector.seconds === stats.fastest)
		return "fastest";
	if (sector.personalFastest) return "personal";
	return "slow";
};

const getDriverName = (driver, racingNumber) =>
	driver?.FullName ??
	driver?.BroadcastName ??
	driver?.Tla ??
	racingNumber;

const Results = () => {
	const [showResult, setShowResult] = useState(null);
	const [openDrivers, setOpenDrivers] = useState(() => new Set());

	// a Set of open driver numbers means several sector panels can stay open at once
	const toggleDriver = (racingNumber) => {
		setOpenDrivers((current) => {
			const next = new Set(current);
			if (next.has(racingNumber)) {
				next.delete(racingNumber);
			} else {
				next.add(racingNumber);
			}
			return next;
		});
	};

	useEffect(() => {
		let isActive = true;
		let timeoutId;

		// wait for each fetch to finish before starting the next one,
		// so slow responses cannot pile up and overwrite each other
		const poll = async () => {
			try {
				await DataResult();
			} finally {
				if (isActive) timeoutId = setTimeout(poll, 250);
			}
		};

		poll();

		return () => {
			isActive = false;
			clearTimeout(timeoutId);
		};
	}, []);

	const DataResult = async () => {
		try {
			const RaceResults = await fetch(
				"http://localhost:3000/api/leaderboard",
				{ cache: "no-store" }
			);
			if (!RaceResults.ok) {
				console.error(
					`Server error (${RaceResults.status}):`,
					await RaceResults.text()
				);
				return;
			}

			const json = await RaceResults.json();
			setShowResult(json);
		} catch (err) {
			console.log(
				"error fetching check if the you ran `npm run dev` in both folders.",
				err
			);
		}
	};

	const racingNumbers = showResult?.Leaderboard ?? [];
	// the live feed mixes a "_kf" keep-alive marker into the list, which is not a driver
	const driverNumbers = racingNumbers.filter(
		(number) => number !== "_kf"
	);
	const lines = showResult?.Lines ?? {};
	const sessionInfo = showResult?.Session ?? {};
	const sessionLabel = getSessionLabel(sessionInfo);
	const qualifyingSegment = getQualifyingSegment(lines, sessionInfo);
	const sectorStats = getSectorStats(lines, qualifyingSegment);
	const sessionName = qualifyingSegment
		? `${sessionLabel} ${qualifyingSegment}`
		: sessionLabel;
	const sessionCode = getSessionCode(sessionLabel, qualifyingSegment);

	return (
		<main className="min-h-screen bg-black px-4 py-8 text-white">
			<div className="mx-auto flex max-w-6xl flex-col gap-6 lg:flex-row">
				<div className="min-w-0 flex-1">
						<header className="mb-6 flex flex-wrap items-end justify-between gap-3 border-b border-zinc-800 pb-4">
						<div>
							<p className="text-xs font-semibold tracking-[0.2em] text-red-500 uppercase">
								Live Timing
							</p>
							<h1 className="mt-1 text-2xl font-bold sm:text-3xl">
								Live Results
							</h1>
						</div>
						<div className="flex flex-wrap items-stretch gap-3">
							<div className="flex flex-col justify-center rounded-lg border border-zinc-800 bg-zinc-900 px-4 py-2">
								<span className="block text-xs text-zinc-400">
									Session
								</span>
								<div className="mt-0.5 flex items-center gap-2">
									<span className="text-lg font-semibold">
										{sessionName}
									</span>
									{sessionCode ? (
										<span className="rounded bg-red-500/15 px-1.5 py-0.5 text-[10px] font-bold tracking-wider text-red-400">
											{sessionCode}
										</span>
									) : null}
								</div>
								<span className="mt-0.5 block text-xs text-zinc-500">
									{valueOrDash(sessionInfo.Meeting?.Name)}
								</span>
							</div>
							<div className="flex flex-col justify-center rounded-lg border border-zinc-800 bg-zinc-900 px-4 py-2 text-right">
								<span className="block text-xs text-zinc-400">
									Current lap
								</span>
								<span className="text-lg font-semibold tabular-nums">
									{valueOrDash(
										showResult?.LapCount?.CurrentLap
									)}
								</span>
							</div>
						</div>
					</header>

					<div className="overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950 shadow-lg">
						<table className="w-full text-left text-sm">
							<thead className="bg-zinc-900 text-xs tracking-wider text-zinc-400 uppercase">
								<tr>
									<th
										scope="col"
										className="w-16 px-4 py-3"
									>
										Pos
									</th>
									<th
										scope="col"
										className="px-4 py-3"
									>
										Driver Name
									</th>
									<th
										scope="col"
										className="px-4 py-3 text-right"
									>
										Best lap
									</th>
									<th
										scope="col"
										className="px-4 py-3 text-right"
									>
										Gap
									</th>
								</tr>
							</thead>
							<tbody className="divide-y divide-zinc-800">
								{driverNumbers.length === 0 ? (
									<tr>
										<td
											colSpan={4}
											className="px-4 py-10 text-center text-zinc-500"
										>
											Waiting for timing data…
										</td>
									</tr>
								) : (
									driverNumbers.map((racingNumber) => {
										const driver = lines[racingNumber] ?? {};
										const fullName = getDriverName(
											driver,
											racingNumber
										);

										return (
											<tr
												key={racingNumber}
												className="transition-colors hover:bg-zinc-900/70"
											>
												<td className="px-4 py-3">
													<span className="inline-flex h-8 w-8 items-center justify-center rounded-md bg-zinc-800 font-bold tabular-nums">
														{valueOrDash(driver.Position)}
													</span>
												</td>
												<td className="px-4 py-3">
													<div className="flex items-center gap-3">
														{driver.TeamColour ? (
															<span
																className="h-8 w-1 shrink-0 rounded-full"
																style={{
																	backgroundColor: `#${driver.TeamColour}`
																}}
															/>
														) : null}
														<div className="min-w-0">
															<div className="flex flex-wrap items-center gap-2">
																<span className="font-semibold text-white">
																	{fullName}
																</span>
																{driver.Tla ? (
																	<span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] font-bold tracking-wider text-zinc-300">
																		{driver.Tla}
																	</span>
																) : null}
															</div>
															{driver.TeamName ? (
																<span className="text-xs text-zinc-500">
																	{driver.TeamName}
																</span>
															) : null}
														</div>
													</div>
												</td>
												<td
													className={`px-4 py-3 text-right font-mono tabular-nums ${
														driver.BestLapTime?.OverallFastest
															? "font-bold text-purple-400"
															: "text-zinc-200"
													}`}
												>
													{valueOrDash(
														driver.BestLapTime?.Value
													)}
												</td>
												<td className="px-4 py-3 text-right font-mono tabular-nums text-zinc-300">
													{valueOrDash(getGapValue(driver))}
												</td>
											</tr>
										);
									})
								)}
							</tbody>
						</table>
					</div>

					<p className="mt-4 text-center text-xs text-zinc-500">
						Best lap and gap to leader update live.
					</p>
				</div>

				<aside className="w-full shrink-0 rounded-xl border border-zinc-800 bg-zinc-950 shadow-lg lg:w-80">
					<div className="flex items-center justify-between border-b border-zinc-800 px-4 py-3">
						<div>
							<p className="text-xs font-semibold tracking-[0.2em] text-red-500 uppercase">
								Drivers
							</p>
							<p className="mt-0.5 text-xs text-zinc-500">
								Tap a driver for sector times
							</p>
						</div>
						<span className="rounded bg-zinc-900 px-2 py-1 text-xs text-zinc-400 tabular-nums">
							{driverNumbers.length}
						</span>
					</div>

					<div className="border-b border-zinc-800 px-4 py-3">
						<div className="flex items-center justify-between gap-2">
							<p className="text-xs font-semibold tracking-[0.2em] text-red-500 uppercase">
								Fastest sectors
							</p>
							{qualifyingSegment ? (
								<span className="rounded bg-red-500/15 px-1.5 py-0.5 text-[10px] font-bold tracking-wider text-red-400">
									Q{qualifyingSegment}
								</span>
							) : null}
						</div>
						<p className="mt-1 text-[10px] text-zinc-500">
							Latest split · segment of their best lap
						</p>
						<div className="mt-3 space-y-2">
							{[0, 1, 2].map((index) => {
								const leader = sectorStats[index]?.leader;

								return (
									<div
										key={index}
										className="flex items-center justify-between gap-2 rounded-md border border-zinc-800 bg-zinc-900/60 px-3 py-2"
									>
										<span className="text-xs text-zinc-400">
											Sector {index + 1}
										</span>
										{leader ? (
											<span className="flex items-center gap-2">
												{leader.segment ? (
													<span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] font-bold text-zinc-300 tabular-nums">
														Q{leader.segment}
														{leader.lap
															? ` L${leader.lap}`
															: ""}
													</span>
												) : null}
												<span className="text-sm font-semibold text-white">
													{leader.name}
												</span>
												<span className="font-mono text-xs text-purple-400 tabular-nums">
													{leader.value}
												</span>
											</span>
										) : (
											<span className="text-xs text-zinc-500">
												—
											</span>
										)}
									</div>
								);
							})}
						</div>
					</div>

					<div className="max-h-[70vh] divide-y divide-zinc-800 overflow-y-auto">
						{driverNumbers.length === 0 ? (
							<p className="px-4 py-8 text-center text-xs text-zinc-500">
								Waiting for timing data…
							</p>
						) : (
							driverNumbers.map((racingNumber) => {
								const driver = lines[racingNumber] ?? {};
								const isOpen = openDrivers.has(racingNumber);
								const sectorTimes = hasLapInSegment(
									driver,
									qualifyingSegment
								)
									? getSectorTimes(driver)
									: [];

								return (
									<div key={racingNumber}>
										<button
											type="button"
											onClick={() =>
												toggleDriver(racingNumber)
											}
											aria-expanded={isOpen}
											aria-controls={
												isOpen
													? `sectors-${racingNumber}`
													: undefined
											}
											className={`flex w-full items-center gap-2 px-3 py-2 text-left transition-colors hover:bg-zinc-900/70 ${
												isOpen ? "bg-zinc-900" : ""
											}`}
										>
											<span className="w-5 shrink-0 text-xs font-bold text-zinc-400 tabular-nums">
												{valueOrDash(driver.Position)}
											</span>
											{driver.TeamColour ? (
												<span
													className="h-6 w-1 shrink-0 rounded-full"
													style={{
														backgroundColor: `#${driver.TeamColour}`
													}}
												/>
											) : null}
											<span className="min-w-0 flex-1 truncate text-sm font-semibold">
												{driver.Tla ||
													getDriverName(
														driver,
														racingNumber
													)}
											</span>
											<span
												className={`shrink-0 text-lg leading-none text-zinc-500 transition-transform ${
													isOpen ? "rotate-90" : ""
												}`}
											>
												›
											</span>
										</button>
										{isOpen ? (
											<div
												id={`sectors-${racingNumber}`}
												className="border-t border-zinc-800/70 bg-black/30 px-3 py-3"
											>
												<div className="mb-2 flex items-center justify-between gap-2">
													<span className="truncate text-xs text-zinc-400">
														{getDriverName(
															driver,
															racingNumber
														)}
													</span>
													<span className="shrink-0 font-mono text-xs text-zinc-300 tabular-nums">
														{valueOrDash(
															driver.BestLapTime?.Value
														)}
													</span>
												</div>
												{sectorTimes.length === 0 ? (
													<p className="text-xs text-zinc-500">
														{qualifyingSegment
															? `No Q${qualifyingSegment} sector times yet.`
															: "No sector times yet."}
													</p>
												) : (
													<div className="grid grid-cols-3 gap-2">
														{sectorTimes.map(
															(sector, index) => {
																const tone =
																	SECTOR_TONES[
																		getSectorTone(
																			sector,
																			sectorStats[
																				index
																			]
																		)
																	];

																return (
																	<div
																		key={index}
																		className={`rounded-md border px-2 py-2 text-center ${tone.box} ${tone.text}`}
																	>
																		<span className="block text-[10px] font-bold tracking-wider uppercase opacity-70">
																			S
																			{index + 1}
																		</span>
																		<span className="mt-0.5 block font-mono text-xs tabular-nums">
																			{sector.value}
																		</span>
																	</div>
																);
															}
														)}
													</div>
												)}
											</div>
										) : null}
									</div>
								);
							})
						)}
					</div>
				</aside>
			</div>
		</main>
	);
};

export default Results;
