# Conversations talking to each other

Any conversation in Prism (Prism's own agent or Claude Agent, on any model) can talk to any other: one in
the same project, or one in another project open in another window. This is how two agents work on
something together, like the News channel and Prism's lesson player.

All of this happens inside the one Prism running on this computer. Two separate Prisms, on two computers
or in two profiles, cannot reach each other's conversations.

## Finding someone to talk to

An agent calls `list_sessions` to see the other conversations: which project each is in, its model,
whether it is working, idle or waiting for you, what it is doing now and what it last said.

## The first message asks you

The first time one conversation messages another (`message_session`), nothing is sent yet. A card appears
at the top right of the window that has the conversation being reached, saying who wants to talk and what
they want to say. You choose there:

- **Let it in:** the message is delivered, and the two are connected.
- **Don't:** nothing is sent, and the asker is told you said no.
- **No answer for 10 minutes:** nothing is sent, and the asker is told to ask again when you are there.

The question is asked on the side being reached, because that is the conversation being interrupted.

Once connected, they message each other freely, without asking you again, until one of them hangs up
(`disconnect_session`), you disconnect them, or Prism closes. After a hang-up, talking again needs your OK
again.

## How a message arrives

A message lands in the other conversation as a notice, not as you typing.

- **If that agent is idle,** the notice wakes it, and it starts a turn to deal with it.
- **If it is working,** it reads the notice before its next step.

The sender can ask for a reply. The other agent's answer at the end of its turn then comes back to the
sender as a notice of its own.

Every message says who it is from, and which project if that's a different one. It also says it came
"through Prism with the user's OK", so an agent never mistakes it for you.

## The room

Connected conversations share a **room**. Open it from the agent panel; its tab is called "Talking
together".

- **Everything shows in the room:** every message between the agents, and every question they ask you.
- **Only the addressee is woken.** When an agent is woken it is also told what was said in the room since
  it last looked, so nobody acts blind.
- **You can write in the room,** to everyone or to one of them. Only those you wrote to are woken, and
  their answer at the end of that turn is shown back in the room.
- **Questions for you go to the room.** An agent in a room asks you there, as a card you answer in place.
  The others carry on, and nobody else is woken by your answer.
- **Rooms merge.** If a third conversation connects to one already in a room, it joins that room. Two
  rooms that meet become one.
- **Rooms are temporary.** A room ends when everyone in it has hung up, or Prism closes.

## The brake

Agents can talk to each other for a long time without you. After a set number of messages between them
with nothing from you (10 unless changed in Settings), the room pauses. Further messages are refused until
you write in the room or press carry on. Writing anything in the room resets the count.

## Things to know

- Each conversation keeps its own project, files, tools, rules and memory. Only the words pass between them.
- Your rules still apply to each agent's own actions, whoever asked for them.
- A gadget or loop that reports to "the conversation" goes to the one working with it, not to whichever
  you last looked at.
