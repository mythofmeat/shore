Feature: Handovers
  When a thread is compacted, the character writes a handover for itself: an
  account of what was said and what it wants to have at hand. The handover opens
  the thread from then on, and the user can read it, change it or take it away.

  Background:
    Given the character "ada"
    And ada has a thread "Garden"

  Rule: The character writes the handover from the whole thread

    Scenario: The handover is asked for as a reply in the thread would be
      When the user compacts "Garden"
      Then the thread's own chat model is asked for the handover
      And it is sent the thread's system prompt and messages, the ones to be kept included
      And ada can use its tools before writing the handover
      And neither the request nor the answer is added to the thread's messages

    Scenario: The character is told what stays
      Given "Garden" has 10 turns
      When the user compacts the thread, keeping 4 turns
      Then ada is told that the last 4 turns stay and that the handover replaces the rest

    Scenario: The user says what to write about
      When the user runs "shore compact --focus 'the beds by the south fence'"
      Then ada is asked to focus the handover on "the beds by the south fence"

    Scenario: A thread is compacted for the second time
      Given "Garden" opens with a handover
      When the user compacts the thread again
      Then ada is asked to carry over what still matters from the earlier handover
      And the thread opens with the new one alone

  Rule: A compacted thread opens with its handover

    Scenario: The next message after a compaction
      Given the user compacted "Garden", keeping 2 turns
      When the user sends "What is left to do?" in the thread
      Then the model is sent the handover, then the 2 turns, then the message

    Scenario: The handover counts toward what fits in the thread
      Given "Garden" opens with a handover of 2,000 tokens
      When the user opens the thread
      Then the room for its messages is smaller by about 2,000 tokens

  Rule: The user can read and change the handover

    Scenario: The handover is printed
      Given "Garden" opens with a handover
      When the user runs "shore handover"
      Then the command prints the handover

    Scenario: The user corrects the handover
      Given "Garden" opens with a handover that says the beans were sown on Monday
      When the user changes "Monday" to "Friday" in it
      Then the thread's next message is sent with the handover as the user left it
      And every client with the thread open shows the change

    Scenario: The handover is replaced from a file
      Given "Garden" opens with a handover
      When the user runs "shore handover --edit < handover.md"
      Then the thread opens with the text of "handover.md"

    Scenario: The handover is taken away
      Given "Garden" opens with a handover
      When the user runs "shore handover --clear"
      Then the thread opens with no handover

    Scenario: A handover is added to a thread that was compacted without one
      Given the user compacted "Garden" without a handover
      When the user adds the handover "The beans are in"
      Then the thread opens with "The beans are in"

    Scenario: A thread that was never compacted has no handover to change
      Given "Garden" was never compacted, and is not a fork
      When the user runs "shore handover --edit"
      Then the command fails and says that the thread has not been compacted yet

    Scenario: An older segment's handover is changed
      Given "Garden" has segments 0 and 1, each with a handover
      When the user changes the handover of segment 0
      Then segment 0 has the handover as the user left it
      And the thread still opens with the handover of segment 1
