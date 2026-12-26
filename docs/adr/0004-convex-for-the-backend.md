# Convex for the backend

We use Convex rather than Postgres (the owner's other project runs on Neon) because its reactive queries make the Agent's changes appear live in the UI with no polling, which is the point of an app the Agent drives while the owner watches. Learning it is also part of the project's purpose as a playground. Sign-in uses WorkOS AuthKit, which Convex supports as a custom JWT provider.
