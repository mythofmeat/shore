Feature: Threads
  A character's conversations are kept in threads. Each has an ID and a context
  of its own: what is said in one thread is not sent to the model in another. A
  thread can also have a label, which is the name that lists show.

  Background:
    Given the character "ada"

  Rule: Every character has a thread from the start

    Scenario: Nobody has talked to the character yet
      Given ada was just created
      When the user opens ada
      Then ada has one thread, "main"

  Rule: Each thread is made under an ID that no live thread has

    Scenario: The user makes a thread
      Given ada has a project "House"
      When the user runs "shore thread new garden --label 'The garden' --project house"
      Then ada has an empty thread with the ID "garden"
      And it is listed as "The garden", in the project "House"

    Scenario Outline: An ID that can't be used is refused
      When the user makes a thread with the ID "<id>"
      Then Shore refuses because the ID is not valid

      Examples:
        | id        |
        | ../escape |
        | two words |
        | -garden   |
        | .garden   |

    Scenario: The ID is taken by a live thread
      Given ada has a thread with the ID "garden"
      When the user makes a thread with the ID "garden"
      Then Shore refuses because the thread already exists

    Scenario Outline: A thread that starts with a text gets its ID from the first five words
      When <a thread is started>
      Then the thread has the ID "<id>"

      Examples:
        | a thread is started                                                     | id                      |
        | the note "Water the plants on the balcony" wakes ada in a new thread    | water-the-plants-on-the |
        | ada starts a thread with the message "The lamp is lit tonight, finally" | the-lamp-is-lit-tonight |
        | the user starts one in the web client with "Where do the beans go now?" | where-do-the-beans-go   |

    Scenario: The first five words are already the ID of another thread
      Given ada has a thread with the ID "where-do-the-beans-go"
      When ada starts a thread with the message "Where do the beans go now?"
      Then the new thread has the ID "where-do-the-beans-go-2"

  Rule: Without a thread chosen, the user is given the most recently active one

    Scenario: The user opens a character without naming a thread
      Given ada has the threads "Garden" and "Roof"
      And the last message in "Roof" is newer than the last one in "Garden"
      When the user opens ada without naming a thread
      Then the thread "Roof" opens

    Scenario: A quiet wake is passed over
      Given ada's most recently active thread is a quiet wake
      When the user opens ada without naming a thread
      Then the most recently active of the other threads opens

    Scenario: The command line keeps to the thread the user chose
      Given the user has chosen the thread "garden" with "shore thread use"
      When the user runs "shore msg send Hello"
      Then "Hello" is sent in the thread "garden"

    Scenario: The thread the command line kept to is gone
      Given the user has chosen the thread "garden" with "shore thread use"
      And there is no longer a thread "garden"
      When the user runs "shore log"
      Then the command says that it falls back to another thread, and shows that one
      And the command line keeps to that thread from then on

    Scenario: A missing thread is asked for by name
      Given ada has no thread "garden"
      When the user runs "shore --thread garden log"
      Then the command fails and says that ada has no thread "garden"

  Rule: Lists show pinned threads first and archived ones last

    Scenario: The threads are listed
      Given ada has pinned threads, threads that are not pinned and archived threads
      When the user runs "shore thread"
      Then the pinned threads come first, in the order they were pinned
      And the others follow, the most recently active first
      And the archived ones come last, the most recently archived first

  Rule: A thread's own model and effort come before its project's, and those before the character's

    Scenario Outline: The model that answers in a thread
      Given ada's model is "small"
      And the project "House" has <project's model>
      And ada has a thread "Garden" in "House" with <thread's model>
      When the user sends a message in "Garden"
      Then the message is answered by "<model>"

      Examples:
        | project's model    | thread's model    | model  |
        | no model           | no model          | small  |
        | the model "middle" | no model          | middle |
        | the model "middle" | the model "large" | large  |

    Scenario: The model and the effort come from different places
      Given the project "House" has the model "middle" and the effort "low"
      And ada has a thread "Garden" in "House" with the effort "high" and no model
      When the user sends a message in "Garden"
      Then the message is answered by "middle" with the effort "high"
