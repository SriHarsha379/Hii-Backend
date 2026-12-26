import { Poll, PollVote } from "../../model/index.js";
import apiResponse from "../../utility/apiResponse.js";
import messages from "../../utility/messages.js";

// GET /polls
const getAllPolls = async (req, res) => {
  try {
    const polls = await Poll.find({ is_deleted: false }).sort({ createdAt: -1 });

    // FIXED (Point 11): Poll.options is just [String] — plain option
    // text, with no vote data on it at all. Individual votes are
    // recorded separately in PollVote (poll_id + option_index per
    // user), but nothing ever aggregated them back onto the poll before
    // sending it here. The frontend expects each option to be an object
    // with a votes/count field; receiving bare strings meant every
    // option always showed 0 votes (0%), regardless of real votes cast.
    const pollIds = polls.map((p) => p._id);
    const tallies = await PollVote.aggregate([
      { $match: { poll_id: { $in: pollIds } } },
      { $group: { _id: { poll_id: "$poll_id", option_index: "$option_index" }, count: { $sum: 1 } } },
    ]);
    const countFor = {};
    tallies.forEach((t) => {
      const pid = String(t._id.poll_id);
      countFor[pid] = countFor[pid] || {};
      countFor[pid][t._id.option_index] = t.count;
    });

    // The frontend reads `poll.id`, not `poll._id` — remapped here rather
    // than changing every reference across the page.
    const mapped = polls.map((p) => {
      const pid = String(p._id);
      const options = (p.options || []).map((opt, i) => ({
        option: opt,
        votes: countFor[pid]?.[i] || 0,
      }));
      const totalVotes = options.reduce((s, o) => s + o.votes, 0);
      return { ...p.toObject(), id: p._id, options, votes: totalVotes };
    });
    return apiResponse.ok(res, mapped, "Polls fetched successfully");
  } catch (err) {
    console.error(err);
    return apiResponse.serverError(res, messages.SERVER_ERROR, err.message);
  }
};

// POST /polls
const createPoll = async (req, res) => {
  try {
    const { title, city, end_date, options } = req.body;
    if (!title || !end_date) {
      return apiResponse.badRequest(res, "Title and end date are required");
    }
    const cleanOptions = Array.isArray(options) ? options.filter((o) => o && o.trim()) : [];
    if (cleanOptions.length < 2) {
      return apiResponse.badRequest(res, "At least 2 options are required");
    }
    const poll = await Poll.create({
      title: title.trim(),
      city: city || "ALL",
      end_date,
      options: cleanOptions,
    });
    const result = { ...poll.toObject(), id: poll._id };
    return apiResponse.created(res, result, "Poll created successfully");
  } catch (err) {
    console.error(err);
    return apiResponse.serverError(res, messages.SERVER_ERROR, err.message);
  }
};

// PATCH /polls/:id/status
const updatePollStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const { status } = req.body;
    if (!["ACTIVE", "PENDING"].includes(status)) {
      return apiResponse.badRequest(res, "Status must be ACTIVE or PENDING");
    }
    const poll = await Poll.findOneAndUpdate(
      { _id: id, is_deleted: false },
      { status },
      { new: true, runValidators: false }
    );
    if (!poll) return apiResponse.notFoundResponse(res, "Poll not found");
    const result = { ...poll.toObject(), id: poll._id };
    return apiResponse.ok(res, result, "Poll status updated");
  } catch (err) {
    console.error(err);
    return apiResponse.serverError(res, messages.SERVER_ERROR, err.message);
  }
};

// DELETE /polls/:id
const deletePoll = async (req, res) => {
  try {
    const { id } = req.params;
    const poll = await Poll.findOneAndUpdate(
      { _id: id, is_deleted: false },
      { is_deleted: true },
      { runValidators: false }
    );
    if (!poll) return apiResponse.notFoundResponse(res, "Poll not found");
    return apiResponse.ok(res, null, "Poll removed");
  } catch (err) {
    console.error(err);
    return apiResponse.serverError(res, messages.SERVER_ERROR, err.message);
  }
};

const updatePoll = async (req, res) => {
  try {
    const { id } = req.params;
    const { title, city, end_date, options } = req.body;
    const updateData = {};
    if (title !== undefined) updateData.title = title;
    if (city !== undefined) updateData.city = city;
    if (end_date !== undefined) updateData.end_date = new Date(end_date);
    if (options !== undefined) updateData.options = options;
    const Poll = (await import('../../model/index.js')).Poll;
    const updated = await Poll.findByIdAndUpdate(id, updateData, { new: true });
    if (!updated) return apiResponse.notFoundResponse(res, 'Poll not found');
    return apiResponse.ok(res, updated, 'Poll updated successfully');
  } catch (error) {
    return apiResponse.serverError(res, 'Server error', error.message);
  }
};

export default { getAllPolls, createPoll, updatePoll, updatePollStatus, deletePoll };